"""Customer operations use isolated synthetic data and never open a real tunnel."""
import csv
from datetime import date, timedelta
from io import StringIO

import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.app import app
from backend.core import advisor
from backend.mobile_gateway import MobileOnly


@pytest.fixture(scope="module")
def api(tmp_path_factory):
    old = db.DB, advisor.KEY
    db.DB = tmp_path_factory.mktemp("visits") / "test.db"
    advisor.KEY = ""
    try:
        with TestClient(app) as client:
            yield client
    finally:
        db.DB, advisor.KEY = old


def reset(api):
    api.post("/api/ingest/simulate", json={"card_count": 10000}).raise_for_status()
    return api.get("/api/retention?size=20").json()


def test_dual_signals_and_source(api):
    result = reset(api)
    assert result["demo"] and result["summary"]["cards"] == 10000
    for x in result["items"]:
        assert len(x["series"]) == 3 and all(len(v) == 6 for v in x["series"])
        assert x["score"] == min(100, sum(points for reason, points in x["factors"]))
        assert x["series"][0][-1] == x["active"]
        assert x["series"][2][-1] == x["fee"]
    expansion = api.get("/api/retention?segment=expand").json()
    assert expansion["total"] and all(x["changes"][1] >= 15 for x in expansion["items"])
    assert all(x["risk"] == "postpaid_overage" and x["score"] < 70 for x in expansion["items"])
    assert any(x["score"] >= 70 for x in result["items"])


def test_mobile_handoff_and_resolution(api):
    reset(api)
    r = next(x for x in api.get("/api/retention?size=20").json()["items"] if x["risk"]=="prepaid_expire")
    url = "/api/retention/" + r["task"] + "/visit"
    before = api.get("/api/h5/bootstrap").json()["kpi"]["resolved_alerts"]
    a = dict(seq=0, channel="PC", outcome="assigned", strategy="renew")
    seq = api.post(url,json=a).json()["seq"]
    assert api.post(url,json=a).status_code == 409
    assert api.get("/api/retention?segment=assigned").json()["items"][0]["task"] == r["task"]
    a.update(seq=seq,channel="H5",outcome="promised")
    assert api.post(url,json=a).status_code == 422
    follow = str(date.today()+timedelta(days=2))
    a["seq"] = api.post(url,json=dict(a,next_date=follow)).json()["seq"]
    assert api.get("/api/retention").json()["summary"]["revenue"] == 0
    assert api.post(url,json=dict(a,outcome="upgraded",resolve_id=r["alert_id"])).status_code == 409
    assert api.post(url,json=dict(a,outcome="renewed",amount=42000,resolve_id=r["alert_id"])).json()["resolved"]
    assert api.get("/api/h5/bootstrap").json()["kpi"]["resolved_alerts"] == before+1
    assert api.get("/api/alerts/"+r["alert_id"]).json()["alert"]["status"] == "resolved"
    done = api.get("/api/retention?segment=done").json()
    assert done["summary"]["revenue"] == 42000 and done["summary"]["early"] == 1
    assert len(done["items"][0]["history"]) == 3
    samples = api.get("/api/retention/samples").content.decode("utf-8-sig")
    assert len(list(csv.reader(StringIO(samples)))) == 2
    assert not any(v in samples for v in (r["name"],r["manager"],r["task"],r["alert_id"],"42000"))
    reset(api)
    assert api.post(url,json=a).status_code == 409
    assert api.get("/api/retention").json()["summary"]["revenue"] == 0


def test_batch_atomic_and_manager(api):
    d = reset(api)
    tasks = [r["task"] for r in d["items"][:4]]
    url = "/api/retention/dispatch"
    assert api.post(url,json=dict(tasks=[tasks[0],"missing"],version=d["version"])).status_code == 409
    assert api.get("/api/retention?segment=assigned").json()["total"] == 0
    assert api.post(url,json=dict(tasks=tasks,version=d["version"])).json()["assigned"] == 4
    assert api.post(url,json=dict(tasks=tasks,version=d["version"])).status_code == 409
    manager = d["items"][0]["manager"]
    mine = api.get("/api/retention",params=dict(manager=manager,segment="assigned")).json()
    assert mine["items"] and all(x["manager"] == manager for x in mine["items"])
    assert mine["summary"]["followed"] == 0
    api.put("/api/rules",json={"recovery_rate_pct":40}).raise_for_status()
    assert api.get("/api/retention?segment=assigned").json()["total"] == 4


def test_local_churn_questions(api):
    reset(api)
    r = api.post("/api/ai/query",json={"question":"流失风险最高的前3户"}).json()
    assert r["mode"] == "local_retention" and len(r["customers"]) == min(r["matched_count"],3)
    assert all(x["score"] >= 70 for x in r["customers"])
    expand = api.post("/api/ai/query",json={"question":"哪些客户有扩容机会"}).json()
    assert expand["matched_count"] == api.get("/api/retention").json()["summary"]["opportunities"]


def test_gateway_and_real_import(api):
    reset(api)
    public = TestClient(MobileOnly(app))
    for key in ["/m","/m/assets/visits.js","/api/h5/bootstrap","/api/retention","/api/retention/revision"]:
        assert public.get(key).status_code == 200
    for key in ["/","/api/rules","/api/retention/samples","/api/webhook","/api/audit/logs"]:
        assert public.get(key).status_code == 403
    assert public.post("/api/retention/dispatch",json={}).status_code == 403
    assert public.post("/api/tunnel/stop").status_code == 403
    row = public.get("/api/retention").json()["items"][0]
    url = "/api/retention/"+row["task"]+"/visit"
    body = dict(seq=0,channel="PC",strategy="review",outcome="false_alarm")
    assert public.post(url,json=body).status_code == 403
    assert public.post(url,json=dict(body,channel="H5")).status_code == 200
    assert api.get("/api/retention").json()["summary"]["outcomes"]["false_alarm"] == 1
    sample = "卡号,账户号,套餐到期日,续约模式,月费\n0000012345678901,Demo,2026-07-27,到期停用,99"
    api.post("/api/ingest/upload",files={"file":("demo.csv",sample.encode())}).raise_for_status()
    assert public.get("/api/h5/bootstrap").status_code == 403
    assert public.get("/api/retention").status_code == 403
    assert api.post("/api/tunnel/start").status_code == 409
    d=api.get("/api/retention").json()
    assert not d["demo"] and not d["items"][0]["series"] and not d["items"][0]["tickets"]
    assert d["items"][0]["fee"] == 99


def test_uumit_shared_pc_receipt_and_simulation_gate(api):
    from run_uumit import application
    reset(api)
    phone = TestClient(application)
    for path in ("/", "/m", "/m/"):
        html = phone.get(path).text
        assert "UUMit" in html and "mActionSheet" in html and "mvForm" in html
        assert '<script src=' not in html and 'rel="stylesheet"' not in html
    assert phone.get("/api/h5/bootstrap").json()["kpi"]["total_cards"] == 10000
    assert phone.get("/api/network-info").status_code == 403
    assert phone.get("/assets/app.js").status_code == 404
    d = api.get("/api/retention?size=20").json()
    r = next(x for x in d["items"] if x["risk"] == "prepaid_expire")
    url = "/api/retention/" + r["task"] + "/visit"
    v = dict(channel="PC", strategy=r["segment"], seq=0, outcome="assigned")
    seq = api.post(url, json=v).json()["seq"]
    v.update(channel="H5", outcome="renewed", seq=seq, amount=86000, resolve_id=r["alert_id"])
    assert phone.post(url, json=v).json()["resolved"]
    assert phone.post(url, json=v).status_code == 409
    d = api.get("/api/retention?segment=done").json()
    assert d["summary"]["revenue"] == 86000 and d["items"][0]["task"] == r["task"]
    assert api.get("/api/alerts/" + r["alert_id"]).json()["alert"]["status"] == "resolved"
    with db.connect(True) as c:
        db.put(c, "webhook", {"enabled":True})
    try:
        assert phone.get("/api/h5/bootstrap").status_code == 403
    finally:
        with db.connect(True) as c:
            db.put(c, "webhook", {"enabled":False})


def test_portrait_groups_and_receipt_focus(api):
    d = reset(api)
    row = next(x for x in d["items"] if x["risk"] == "prepaid_expire")
    for manager in ("", row["manager"]):
        scope = dict(manager=manager)
        summary = api.get("/api/retention", params=scope).json()["summary"]
        assert sum(summary["groups"].values()) == summary["count"]
        for key, count in summary["groups"].items():
            group = api.get("/api/retention", params=dict(scope, segment=key)).json()
            assert count == group["total"]
            assert all(r["segment"] == key and not r["done"] for r in group["items"])
    task = row["task"]
    visit = dict(outcome="renewed", channel="H5", amount=86000, seq=0,
                 resolve_id=row["alert_id"], strategy="renew")
    api.post(f"/api/retention/{task}/visit", json=visit).raise_for_status()
    after = api.get("/api/retention", params={"focus":task}).json()
    assert after["focus_closed"] and after["summary"]["revenue"] == 86000
    assert sum(after["summary"]["groups"].values()) + 1 == d["summary"]["count"]
    assert not api.get("/api/retention", params={"focus":task,"manager":"无此经理"}).json()["focus_closed"]
    closed = api.get("/api/retention", params={"focus":task,"segment":"done"}).json()["items"][0]
    assert closed["task"] == task and closed["history"][0]["score"] == row["score"]
    assert closed["history"][0]["alert_id"] == row["alert_id"]
    assert closed["score"] == min(100, sum(points for _,points in closed["factors"]))

def test_order_before_pagination(api):
    manager=reset(api)["items"][0]["manager"]
    for order, key in (("value",lambda r:-r["fee"]),("risk",lambda r:-r["score"]),
                       ("due",lambda r:r["due"] if r["due"] is not None else 1e9)):
        def load(page, size):
            res=api.get("/api/retention",params=dict(manager=manager,order=order,page=page,size=size))
            res.raise_for_status()
            assert res.json()["order"]==order
            return res.json()["items"]
        full=load(1,20)
        assert len(full)>2 and all(r["manager"]==manager for r in full)
        assert full==sorted(full,key=key)
        assert load(1,2)+load(2,2)==full[:4]
    assert api.get("/api/retention?order=unknown").status_code==422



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
