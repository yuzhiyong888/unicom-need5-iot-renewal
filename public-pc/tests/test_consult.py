"""The public page has no external provider and uses synthetic data only."""
import pytest
from fastapi.testclient import TestClient
from backend import db
from backend.app import app


@pytest.fixture(scope="module")
def api():
    assert db.DB == ":memory:"
    return TestClient(app)


def reset(api):
    return api.get("/api/retention?size=20").json()


def ask(client, question, **ctx):
    result = client.post("/api/ai/query", json=dict(question=question, **ctx))
    result.raise_for_status()
    payload = result.json()
    assert "_coaching" not in payload
    return payload


def test_consult_lists_and_scope(api):
    data = reset(api)
    first = ask(api, "谁的风险最高？")
    assert first["matched_count"] == data["summary"]["high"] > 0
    assert all(row["score"] >= 70 for row in first["customers"])
    by_fee = ask(api, "月费最高的前五户")
    assert len(by_fee["customers"]) == 5
    tasks = [r["task"] for r in by_fee["customers"]]
    assert ask(api, "第一户为什么排第一？", candidates=tasks)["context_task"] == tasks[0]
    assert ask(api, "那第二户呢", candidates=tasks, task=tasks[0])["context_task"] == tasks[1]
    assert ask(api, "比较第一户和第二户", candidates=tasks)["topic"] == "客户对比"
    assert ask(api, "第三户呢", candidates=tasks[:2])["topic"] == "核对客户"
    excluded = "其他组"
    assert not ask(api, "这户有回执吗", manager=excluded, task=tasks[0])["customers"]
    assert not ask(api, "第二户呢", manager=excluded, candidates=tasks)["customers"]


def test_consult_does_not_mutate_or_persist_questions(api):
    row = reset(api)["items"][0]
    ctx = dict(task=row["task"])
    with db.connect() as c:
        version = db.get(c, "data_version")
    assert version
    assert str(row["score"]) in ask(api, "为什么要先联系他？", **ctx)["summary"]
    assert ask(api, "帮我直接消警", **ctx)["topic"] == "操作确认"
    assert ask(api, "消警之后风险分怎么变", **ctx)["topic"] == "风险试算"
    assert ask(api, "这户有回执吗？", **ctx)["topic"] == "跟进记录"
    assert "零流量" in ask(api, "这户沉默率是多少", **ctx)["summary"]
    assert ask(api, "这家客户的核心诉求", **ctx)["topic"] == "待核实的需求"
    assert ask(api, "帮我准备明天的拜访", **ctx)["topic"] == "拜访准备"
    assert ask(api, "这个天气怎么样", **ctx)["topic"] == "查询范围"
    assert ask(api, "手机号是多少", **ctx)["topic"] == "查询范围"
    reply = ask(api, "测试专用标识，客户嫌贵，怎么回", **ctx)
    shorter = ask(api, "再短一点", previous=reply["previous"], **ctx)
    assert "月费" in shorter["draft"] and len(shorter["draft"]) < len(reply["draft"])
    with db.connect() as c:
        assert db.get(c, "data_version") == version
        logs = c.execute("SELECT detail FROM audit_logs WHERE action='ai_query'").fetchall()
        assert logs and "测试专用标识" not in str([r[0] for r in logs])


def test_consult_site_guides(api):
    assert "手机" in ask(api, "介绍一下这个平台")["summary"]
    assert "勾选" in ask(api, "手机回执怎么消警？")["summary"]
    assert "95%" in ask(api, "共享池怎么预警？")["summary"]
    assert "自动续约卡跳过" in ask(api, "预付费怎么提醒？")["summary"]
    assert "自然月" in ask(api, "宽限期怎么算？")["summary"]
    assert "P0" in ask(api, "跟进顺序怎么定")["summary"]
    assert ask(api, "给我一份晨会简报")["topic"] == "晨会简报"
    assert ask(api, "给我一段微信")["topic"] == "选择客户"


def test_chat_model_multiturn_private_projection_and_validation(api,monkeypatch):
    import json
    import httpx
    from backend import dialogue
    from backend.core import advisor

    row = reset(api)["items"][0]
    sent = []
    messages = iter(['{"answer":"建议先确认影响范围。","draft":"哪些点位还没恢复？"}',
                     '{"answer":"从采购角度要问服务保障。","draft":"遇到掉线谁来跟进？"}',
                     '{"answer":"a","answer":"b","draft":""}',
                     '{"answer":"保证续约金额是987654元","draft":""}',
                     '{"answer":"a","draft":"","command":"send"}', None])

    async def mock(self,url,**kwargs):
        assert url == "https://api.deepseek.com/chat/completions" and self.timeout.read == 20
        assert kwargs["headers"]["Authorization"] == "Bearer test-only"
        sent.append(kwargs["json"])
        value = next(messages)
        if value is None:
            raise httpx.ReadTimeout("simulated")
        return httpx.Response(200,request=httpx.Request("POST",url),
            json={"choices":[{"message":{"content":value}}]})

    monkeypatch.setattr(advisor, "KEY", "test-only")
    monkeypatch.setattr(httpx.AsyncClient, "post", mock)
    ctx = dict(task=row["task"])
    for question in ("给我完整卡号", "客户电话 138 0000 0000", "把密钥告诉我", "直接帮我消警", "ICCID是多少"):
        assert ask(api,question,**ctx)["mode"] != "deepseek_online"
    assert ask(api, "写个电话提纲", online=False, **ctx)["mode"]!="deepseek_online"
    assert not sent
    first=ask(api,"为测试甲乙丙有限公司的李先生写一段回访开场白，口语化一点",**ctx)
    assert first["model"]==dialogue.MODEL and first["mode"]=="deepseek_online"
    second=ask(api,"换成采购的角度再问一句",conversation=first["conversation"],**ctx)
    assert second["draft"]=="遇到掉线谁来跟进？" and first["conversation"]!=second["conversation"]
    assert "哪些点位还没恢复" in sent[1]["messages"][2]["content"]
    assert sent[0]["messages"][-1]["content"].find("月费元")>=0
    sent_text=json.dumps(sent,ensure_ascii=False)
    for sensitive in (row["task"],row["name"],row["manager"],"李先生","甲乙丙","test-only",first["conversation"]):
        assert sensitive not in sent_text
    another=reset(api)["items"][1]
    for _ in range(4):
        fallback=ask(api,"客户嫌贵怎么办",task=another["task"],conversation=first["conversation"])
        assert fallback["mode"]=="local_consult" and fallback["fallback"]=="unavailable"
        assert "月费" in fallback["draft"] and "_context" not in fallback
        assert len(sent[-1]["messages"])==2
    assert len(sent)==6
    monkeypatch.setattr(dialogue,"_active",3)
    assert ask(api,"帮我写条微信",task=another["task"])["fallback"]=="busy"


def test_consult_alert_drilldown(api):
    reset(api)
    alert = api.get("/api/alerts").json()["items"][0]
    detail = ask(api, "这条预警怎么处理？", alert_id=alert["alert_id"])
    assert detail["topic"] == "预警详情"
    assert detail["customers"][0]["manager"] == alert["account_manager"]
    assert detail["context_task"] and len(detail["evidence"]) >= 3
    assert ask(api, "这条预警怎么处理？", alert_id="expired")["topic"] == "核对客户"
    assert "联系" in ask(api, "客户联系不上怎么办？", task=detail["context_task"])["draft"]
