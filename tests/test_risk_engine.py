from io import BytesIO
from time import perf_counter

import httpx
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.app import app
from backend.core import advisor
from backend.core.risk_engine import GRACE, POST, PRE, overview, scan
from backend.core.simulator import simulate
from backend.schemas import Rules


def cards(n):
    f = simulate(10000).iloc[:n].copy()
    f["account_id"] = [f"A{i}" for i in range(n)]
    f["billing_mode"] = "prepaid_single"
    f["expire_date"] = "2026-07-26"
    f["monthly_fee"] = 10.
    return f


def test_pool():
    f = cards(10)
    f["account_id"] = "A"
    f["billing_mode"] = "postpaid_pool"
    f["used_mb"] = [4096.] + [1024.] * 6 + [0.] * 3
    f["pool_total_mb"] = 10240
    f.loc[0, "pool_total_mb"] = 0
    a, = scan(f)["alerts"]
    assert a["severity"] == "critical" and a["metric_primary"] == 100
    assert a["anomaly_card_count"] == 1 and a["anomaly_cards"][0]["anomaly_ratio"] == 4
    assert a["metric_detail"]["est_overage_cost"] == 12.5
    assert a["metric_detail"]["projected_overage_gb"] == pytest.approx(10/24, abs=1e-6)
    for pct, expected in [(95, "high"), (94.9, "medium"), (85, "medium"), (84, None)]:
        f["pool_total_mb"] = 10240 * 100 / pct
        result = scan(f)["alerts"]
        assert (result[0]["severity"] if result else None) == expected


def test_prepaid_and_grace():
    f = cards(10)
    f["expire_date"] = (pd.Timestamp("2026-07-25") + pd.to_timedelta([-1, 0, 3, 4, 15, 16, 31, 2, 1, 2], unit="D")).strftime("%Y-%m-%d")
    f.loc[7, "card_status"] = "suspended"
    f.loc[8, "renewal_mode"] = "auto_renew"
    f.loc[[8, 9], "card_status"] = "inactive"
    f.loc[[8, 9], "issue_date"] = str((pd.Timestamp("2026-08-31") - pd.Timedelta(days=360)).date())
    f.loc[9, "grace_expire_date"] = "2026-09-01"
    s = scan(f)
    stages = {a["account_id"]: a["severity"] for a in s["alerts"] if a["risk_type"] == PRE}
    assert stages == {"A1":"critical", "A2":"critical", "A3":"high", "A4":"high", "A5":"medium", "A9":"critical"}
    g, = [a for a in s["alerts"] if a["risk_type"] == GRACE]
    assert g["account_id"] == "A8" and g["metric_detail"]["earliest_expire_date"] == "2026-08-31"
    assert g["at_risk_revenue"] == 120
    k = overview(s, Rules())["kpi"]
    assert k["prepaid_auto_renew_skipped"] == 1 and k["prepaid_expiring_cards"] == 5
    f.loc[8, "grace_expire_date"] = "2027-01-01"
    assert scan(f, "2026-12-31")["alerts"][0]["risk_type"] == GRACE


def test_grace_threshold():
    f = cards(100)
    f["card_status"] = "inactive"
    f["grace_expire_date"] = "2026-08-01"
    f["account_id"] = "same"
    for size, severity in [(100, "critical"), (99, "high")]:
        a, = [a for a in scan(f.iloc[:size])["alerts"] if a["risk_type"] == GRACE]
        assert a["severity"] == severity and a["card_count"] == size


@pytest.fixture(scope="module")
def api(tmp_path_factory):
    old = db.DB, advisor.KEY
    db.DB = tmp_path_factory.mktemp("sim") / "test.db"
    advisor.KEY = ""
    try:
        with TestClient(app) as client:
            yield client
    finally:
        db.DB, advisor.KEY = old


def test_health(api):
    assert api.get("/").status_code == 200
    assert api.get("/api/health").json()["total_cards"] == 50000
    assert api.options("/api/health", headers={"Origin":"http://localhost", "Access-Control-Request-Method":"GET"}).status_code == 200
    with db.connect() as c:
        assert c.execute("PRAGMA journal_mode").fetchone()[0] == "wal"


@pytest.mark.parametrize("n", [100000, 200000])
def test_performance(api, n):
    t = perf_counter()
    result = api.post("/api/ingest/simulate", json={"card_count": n}).json()
    print("cards", n, {k:v for k,v in result.items() if k.endswith("_ms")}, "HTTP_ms", db.elapsed(t))
    assert result["calc_ms"] <= 2500
    k = result["overview"]["kpi"]
    assert k["total_cards"] == n
    assert min(k["postpaid_high_risk_accounts"], k["prepaid_expiring_cards"], k["grace_expiring_cards"]) > 0


def test_workflow(api):
    api.post("/api/ingest/simulate", json={"card_count":10000})
    view = api.get("/api/dashboard/overview?manager=&ref_date=").json()
    assert api.get("/api/dashboard/overview", params={"manager":view["managers"][0]}).json()["kpi"]["total_cards"] < 10000
    a = api.get("/api/alerts", params={"risk_type":PRE, "stage_tag":"T-15"}).json()["items"][0]
    aid = a["alert_id"]
    url = "/api/alerts/" + aid
    detail = api.get(url).json()
    assert len(detail["monthly_trend"]) == 6 and detail["ai_advice"] is None
    assert "iccid_masked" in detail["sample_cards"][0]
    draft = api.post(url+"/ai-advice", json={}).json()
    assert draft["mode"] == "offline_fallback" and len(draft["advice"]["action_steps"]) == 3
    assert api.get(url).json()["ai_advice"] == draft
    send = dict(alert_ids=[aid, aid], channel="sms", recipient_role="manager")
    ack = api.post("/api/notifications/send", json=send).json()
    assert ack["sent_count"] == ack["dedup_skipped"] == 1
    assert api.get("/api/notifications").json()["total"] == 1
    assert api.patch(url+"/status", json={"status":"resolved"}).json()["cancelled_reminders"] == 1
    assert api.get("/api/rules").json()["postpaid_threshold_pct"] == 95
    change = api.put("/api/rules", json={"postpaid_threshold_pct":85}).json()
    assert change["overview"]["kpi"]["postpaid_high_risk_accounts"] > view["kpi"]["postpaid_high_risk_accounts"]
    assert api.get(url).json()["alert"]["status"] == "resolved"
    assert api.post("/api/notifications/send", json=dict(send,channel="voice")).json()["sent_count"] == 0
    for scenario in ("normal_25th", "captcha_blocked"):
        assert api.post("/api/ingest/trigger-auto-demo", json=dict(scenario=scenario)).json()["job_id"]
    assert api.get("/api/ingest/jobs").json()["items"][0]["status"] == "captcha_blocked"
    q = api.post("/api/ai/query", json={"question":"25号最危险的前5个超套账户"}).json()
    assert len(q["items"]) == 5 and all(x["risk_type"] == POST for x in q["items"])
    assert api.get("/api/export/alerts").content.startswith(b"\xef\xbb\xbf")
    assert api.get("/api/alerts/missing").status_code == 404


@pytest.mark.parametrize("ext", ["csv", "xlsx"])
def test_import(api, ext):
    raw = pd.DataFrame([{"卡号":"0012345678901234", "客户编码":"0008", "客户名称":"秘密企业", "客户经理":"王强",
                         "自定义列":"0002", "计费模式":"预付费单连接", "续约模式":"到期停用", "套餐到期日":"2026-07-26",
                         "客户经理手机号":"13711110000", "客户联系人电话":"13922223333", "接入号":"13899991111"}])
    buf = BytesIO()
    if ext == "xlsx":
        raw.to_excel(buf, index=False)
    else:
        raw.to_csv(buf, index=False)
    files = {"file":("sample."+ext, buf.getvalue())}
    preview = api.post("/api/ingest/preview-columns", files=files)
    assert preview.json()["suggested_mapping"]["iccid"] == "卡号"
    response = api.post("/api/ingest/upload", files=files, data={"mapping_json":'{"自定义列":"account_id"}'})
    assert response.json()["masked_fields_count"] == 5
    with db.connect() as c:
        row = dict(c.execute("SELECT * FROM cards").fetchone())
    assert row["account_id"] == "0002" and row["customer_id"] == "0008" and row["iccid"].startswith("00")
    for key in ["卡号", "客户名称", "客户经理手机号", "客户联系人电话", "接入号"]:
        assert raw[key][0] not in str(row) + preview.text + response.text
    assert api.get("/api/audit/logs").json()["items"][0]["pii_masked_count"] == 5
    assert api.put("/api/rules", json={}).status_code == 200


def test_provider(api, monkeypatch):
    alert = api.get("/api/alerts").json()["items"][0]
    url = "/api/alerts/" + alert["alert_id"] + "/ai-advice"
    monkeypatch.setattr(advisor, "KEY", "test")
    seen = []
    async def failed(self, url, **kwargs):
        seen.append(kwargs["json"])
        raise httpx.ReadTimeout("test")
    monkeypatch.setattr(httpx.AsyncClient, "post", failed)
    assert api.post(url, json={"force_refresh":True}).json()["mode"] == "offline_fallback"
    assert seen and alert["customer_name"] not in str(seen)

    async def success(self, url, **kwargs):
        import json
        draft = json.dumps(advisor.template(alert))
        return httpx.Response(200, request=httpx.Request("POST", url),
                              json={"choices":[{"message":{"content":draft}}]})
    monkeypatch.setattr(httpx.AsyncClient, "post", success)
    assert api.post(url, json={"force_refresh":True}).json()["mode"] == "deepseek_online"


def test_rollover(api):
    raw = cards(1)
    raw["iccid"] = "1234567890123456789"
    raw["expire_date"] = "2026-08-05"
    def upload():
        return api.post("/api/ingest/upload", files={"file":("data.csv",raw.to_csv(index=False))})
    assert upload().status_code == 200
    aid = api.get("/api/alerts").json()["items"][0]["alert_id"]
    assert api.patch("/api/alerts/"+aid+"/status",json={"status":"resolved"}).status_code == 200
    assert api.put("/api/rules", json={"prepaid_second_days":12}).status_code == 200
    assert api.get("/api/alerts/"+aid).json()["alert"]["status"] == "resolved"
    raw["expire_date"] = "2027-01-01"
    assert upload().status_code == 200
    assert api.get("/api/alerts").json()["total"] == 0


def test_unicom_jasper_import(api):
    jasper = pd.DataFrame([
        {
            "ICCID": "10680489908613044", "添加日期": "2016-11-30 15:51:27", "MSISDN": "297657999045",
            "IMSI": "373600448045", "周期累计用量(MB)": "11.605", "SIM卡状态": "已激活",
            "激活时间": "2017-02-28 16:29:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
        {
            "ICCID": "13032878762147016", "添加日期": "2016-11-30 15:51:27", "MSISDN": "237053429017",
            "IMSI": "392741523017", "周期累计用量(MB)": "4.9086", "SIM卡状态": "已激活",
            "激活时间": "2017-02-15 00:34:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
        {
            "ICCID": "1.3947343850713e+16", "添加日期": "2016-11-30 15:51:27", "MSISDN": "249043700001",
            "IMSI": "300555339001", "周期累计用量(MB)": "0", "SIM卡状态": "已激活",
            "激活时间": "2018-05-31 21:53:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
        {
            "ICCID": "12594499132489002", "添加日期": "2016-11-30 15:51:27", "MSISDN": "294445833002",
            "IMSI": "396893729002", "周期累计用量(MB)": "0", "SIM卡状态": "已激活",
            "激活时间": "2018-05-31 21:53:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
        {
            "ICCID": "13238727525067072", "添加日期": "2016-11-30 15:51:27", "MSISDN": "200168186072",
            "IMSI": "377496531072", "周期累计用量(MB)": "0", "SIM卡状态": "已激活",
            "激活时间": "2018-05-31 21:53:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
        {
            "ICCID": "13730512069096032", "添加日期": "2016-11-30 15:51:27", "MSISDN": "203513546031",
            "IMSI": "316701169031", "周期累计用量(MB)": "0", "SIM卡状态": "已激活",
            "激活时间": "2018-05-31 21:53:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
        {
            "ICCID": "10199778282120038", "添加日期": "2016-11-30 15:51:27", "MSISDN": "216483113038",
            "IMSI": "307539392038", "周期累计用量(MB)": "0", "SIM卡状态": "已停用",
            "激活时间": "2016-08-15 18:53:27", "资费计划": "TEST00000001_MON-FLEX_1M_SP",
            "发货日期": "2016-08-03 15:51:27", "设备账户": "TEST001", "运营商账户ID": "TEST00000001",
        },
    ])
    files = {"file": ("unicom_jasper.csv", jasper.to_csv(index=False).encode("utf-8-sig"))}
    prev = api.post("/api/ingest/preview-columns", files=files)
    assert prev.status_code == 200
    sm = prev.json()["suggested_mapping"]
    assert sm["used_mb"] == "周期累计用量(MB)" and sm["plan_name"] == "资费计划"
    up = api.post("/api/ingest/upload", files=files)
    assert up.status_code == 200
    body = up.json()
    assert body["card_count"] == 7
    assert body["quality"]["sci_notation_iccid_count"] == 1
    assert body["quality"]["detected_format"] == "中国联通物联网平台(Jasper原版导出)"
    assert body["alerts_created"] == 1
    alert = api.get("/api/alerts").json()["items"][0]
    assert alert["risk_type"] == POST and alert["anomaly_card_count"] >= 1


def test_h5_customers_contacts_and_webhook(api):
    # Standalone /m H5 mobile app & isolated /m/assets + single-call /api/h5/bootstrap
    m_resp = api.get("/m")
    assert m_resp.status_code == 200 and "通通助手" in m_resp.text and "/m/assets/mobile.js" in m_resp.text
    assert "cdn.tailwindcss.com" not in m_resp.text  # zero heavy CDN runtime for silky 60fps mobile
    assert api.get("/m/assets/mobile.js").status_code == 200
    assert api.get("/m/assets/mobile.css").status_code == 200
    assert api.get("/m/assets/tongtong-mascot.svg").status_code == 200
    boot = api.get("/api/h5/bootstrap")
    assert boot.status_code == 200
    bj = boot.json()
    assert "kpi" in bj and "alerts" in bj and "customers" in bj
    if bj["alerts"]:
        assert "instant_advice" in bj["alerts"][0] and bj["alerts"][0]["instant_advice"]["call_script"]

    # Customer 360 portrait endpoint
    cust = api.get("/api/customers").json()
    assert cust["total"] >= 1
    first = cust["items"][0]
    assert "health_score" in first and "silent_ratio_pct" in first

    # Dual-table contacts merge updates account_manager on previously imported Unicom Jasper cards
    tpl = api.get("/api/ingest/contacts-template")
    assert tpl.status_code == 200 and tpl.content.startswith(b"\xef\xbb\xbf")
    merge = api.post("/api/ingest/upload-contacts", files={"file": ("contacts.csv", tpl.content)})
    assert merge.status_code == 200
    assert merge.json()["matched_accounts"] >= 1 and merge.json()["matched_cards"] >= 1
    after = api.get("/api/alerts").json()["items"][0]
    assert after["account_manager"] == "张伟(郑州东区)"

    # Webhook config persistence + URL masking
    put = api.put("/api/webhook", json={
        "enabled": True,
        "url": "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-123456",
        "provider": "auto",
        "h5_base_url": "http://127.0.0.1:8000",
    })
    assert put.status_code == 200 and put.json()["configured"] is True
    assert "secret-token" not in put.json()["url_masked"]
    assert api.get("/api/webhook").json()["enabled"] is True

    # Network info, on-demand tunnel toggle fields & offline SVG QR code endpoint
    net = api.get("/api/network-info").json()
    assert net["qr_url"].endswith("/m")
    assert "tunnel_running" in net and "tunnel_available" in net
    stopped = api.post("/api/tunnel/stop").json()
    assert stopped["tunnel_running"] is False and stopped["mode"] == "lan"
    qr = api.get("/api/qrcode.svg", params={"url": net["qr_url"]})
    assert qr.status_code == 200 and "<svg" in qr.text





@pytest.mark.parametrize("encoding", ["gbk", "gb18030", "utf-8-sig"])
def test_tabular_encodings(encoding):
    from backend.core import cleaner
    from types import SimpleNamespace
    text = ("物联网卡号\t计费账户ID\t是否自动续费\t预付费到期日期\t已用流量\t发卡时间\n"
            "8.9860100000000001234E+19\t0001\t否\t2026年7月28日\t0\t脏日期\n"
            "00123456789012345678\t0002\t是\t2026/07/28\t\t\n"
            "00123456789012345679\t0003\t\t2026-07-27\t100\t\n")
    data = cleaner.read(SimpleNamespace(filename="cards.csv", file=BytesIO(text.encode(encoding))))
    f, report = cleaner.clean(data)
    assert len(f) == 3 and report["silent_ratio_pct"] == 50
    assert report["repaired_iccid_count"] == report["invalid_date_count"] == 1
    assert f.iccid.tolist()[0] == "898601****1234" and f.iccid.tolist()[1].startswith("00")
    assert f.account_id.tolist() == ["0001", "0002", "0003"]
    assert [(a["account_id"], a["severity"]) for a in scan(f)["alerts"]] == [("0001", "critical")]


def test_workbook_contract_and_version(api, monkeypatch):
    buf = BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as writer:
        pd.DataFrame({"说明": ["联通物联网"]}).to_excel(writer, sheet_name="说明", index=False)
        pd.DataFrame({"卡号": ["0000001234567890"], "账户号": ["A101"], "到期处理策略": ["到期停用"],
                      "套餐到期时间": ["2026-08-08"], "月费": [200]}).to_excel(writer, sheet_name="预付费", index=False)
        pd.DataFrame({"ICCID": ["0000001234567891"], "客户账号": ["B102"], "发卡日期": ["2025-08-10"],
                      "激活宽限期截止日期": ["错误"]}).to_excel(writer, sheet_name="宽限期", index=False)
    files = {"file": ("multi.xlsx", buf.getvalue())}
    prev = api.post("/api/ingest/preview-columns", files=files).json()
    assert "0000001234567890" not in str(prev)
    upload = api.post("/api/ingest/upload", files=files).json()
    assert upload["card_count"] == 2 and upload["quality"]["auto_filled"]
    paths = ["/api/dashboard/overview", "/api/customers", "/api/h5/bootstrap"]

    def views():
        return [api.get(path).json() for path in paths]

    ov, customers, mobile = views()
    assert mobile["kpi"]["total_cards"] == 2
    assert mobile["customers"] == customers["items"]
    assert {a["risk_type"] for a in mobile["alerts"]} == {PRE, GRACE}
    assert all(a["instant_advice"]["customer_sms"] for a in mobile["alerts"])
    assert "sample_cards" not in str(mobile)
    with monkeypatch.context() as patch:
        patch.setattr(db, "load", lambda *args: pytest.fail("warm response rebuilt"))
        assert views() == [ov, customers, mobile]
    aid = next(a["alert_id"] for a in mobile["alerts"] if a["risk_type"] == PRE)
    with pytest.raises(RuntimeError):
        with db.connect(True) as c:
            c.execute("INSERT OR REPLACE INTO states VALUES(?,?,?)", (aid, "resolved", db.now()))
            assert next(a for a in db.load(c)["alerts"] if a["alert_id"] == aid)["status"] == "resolved"
            raise RuntimeError("rollback")
    assert views()[2] == mobile
    assert api.patch(f"/api/alerts/{aid}/status", json={"status": "resolved"}).status_code == 200
    ov, customers, mobile = views()
    assert ov["kpi"]["resolved_alerts"] == mobile["kpi"]["resolved_alerts"] == 1
    assert sum(x["resolved_alerts"] for x in customers["items"]) == 1
    assert next(a for a in mobile["alerts"] if a["alert_id"] == aid)["status"] == "resolved"
    assert api.put("/api/rules", json={"prepaid_first_days": 13, "prepaid_second_days": 3}).status_code == 200
    ov, customers, mobile = views()
    assert ov["kpi"]["resolved_alerts"] == mobile["kpi"]["resolved_alerts"] == 0
    assert sum(x["resolved_alerts"] for x in customers["items"]) == 0


def test_combined_query_and_exact_threshold():
    f = cards(6)
    f["customer_id"] = list("abcdef")
    f["industry"] = ["车联网"] * 5 + ["工业网关"]
    f["account_manager"] = ["张伟(东区)"] * 4 + ["李娜"] * 2
    f["used_mb"] = [0., 0., 0., 10., 0., 0.]
    f["monthly_fee"] = [5000., 6000., 50000/12, 9000., 9000., 9000.]
    snap = scan(f)
    q = advisor.query("张伟负责的车联网预付费沉默率高且敞口超5万 Top 1", snap)
    assert q["matched_count"] == 2 and len(q["items"]) == 1
    assert "132,000.00" in q["summary"]
    assert advisor.query("张伟预付费敞口≥5万按金额前二", snap)["matched_count"] == 4
    assert advisor.query("T-15首次提醒", snap)["matched_count"] == 0
    f["billing_mode"] = "postpaid_pool"
    f["used_mb"] = 94.999
    f["pool_total_mb"] = 100.
    assert all(a["severity"] == "medium" for a in scan(f)["alerts"])


def test_external_allowlists(monkeypatch, api):
    import json
    import asyncio
    from importlib import import_module
    app_module = import_module("backend.app")
    a = scan(cards(1))["alerts"][0]
    secret = "真实企业13811112222"
    a.update(customer_name=secret, industry=secret, account_id=secret, reason_tags=[secret])
    monkeypatch.setattr(advisor, "KEY", "mock")
    answer = {"first_action": "先核对停用影响与审批周期"}

    async def mock(self, url, **kwargs):
        assert secret not in str(kwargs["json"])
        return httpx.Response(200, request=httpx.Request("POST", url), json={
            "choices": [{"message": {"content": json.dumps(answer)}}]})

    monkeypatch.setattr(httpx.AsyncClient, "post", mock)
    assert asyncio.run(advisor.advise(a))["mode"] == "deepseek_online"
    answer["extra"] = "虚构优惠"
    assert asyncio.run(advisor.advise(a))["mode"] == "offline_fallback"
    seen = []
    monkeypatch.setattr(app_module, "_dispatch_webhook", lambda cfg, title, text: seen.append(text) or {})
    api.put("/api/webhook", json={"enabled": True, "url": "https://example.invalid",
                                  "h5_base_url": "https://example.invalid/?name=" + secret})
    api.post("/api/ingest/simulate", json={"card_count": 10000})
    aid = api.get("/api/h5/bootstrap").json()["alerts"][0]["alert_id"]
    api.post("/api/notifications/send", json=dict(alert_ids=[aid], channel="wecom",
             recipient_role="manager", custom_content=secret))
    assert seen and "真实企业" not in seen[0] and "13811112222" not in seen[0]
    api.put("/api/webhook", json={"enabled": False})


def test_warm_bootstrap_baseline(api):
    from statistics import median
    url = "/api/h5/bootstrap"
    reference = api.get(url).content
    times = []
    for _ in range(15):
        start = perf_counter()
        response = api.get(url)
        times.append((perf_counter() - start) * 1000)
        assert response.content == reference
    print("H5 warm TestClient median ms", median(times))
    # Leave headroom for CI scheduling. The strict budget measures the server-side cache.
    assert median(times) < 30
    start = perf_counter()
    for _ in range(100):
        assert db.peek(("mobile", "")) is not None
    assert (perf_counter() - start) * 10 < 5

def test_supplemental_sheet_and_grace_independence():
    from backend.core import cleaner
    from types import SimpleNamespace

    buf = BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as writer:
        pd.DataFrame({"卡号": ["000123456789012345"], "账户号": ["X"], "套餐到期日": ["2026-08-05"],
                      "续约方式": ["到期停用"]}).to_excel(writer, sheet_name="预付费", index=False)
        pd.DataFrame({"ICCID": ["000123456789012345"], "账户号": ["X"],
                      "宽限期到期日期": [46235]}).to_excel(writer, sheet_name="库存", index=False)
    data = cleaner.read(SimpleNamespace(filename="cards.xlsx", file=BytesIO(buf.getvalue())))
    f, report = cleaner.clean(data)
    assert report["duplicate_rows"] == 1 and len(f) == 1
    assert {a["risk_type"] for a in scan(f)["alerts"]} == {PRE, GRACE}
    f["renewal_mode"] = "auto_renew"
    assert [a["risk_type"] for a in scan(f)["alerts"]] == [GRACE]


def test_advice_and_manager_cache_invalidation(api):
    boot = "/api/h5/bootstrap"
    all_data = api.get(boot).json()
    first = all_data["alerts"][0]
    params = {"manager": first["account_manager"]}
    subset = api.get(boot, params=params).json()
    assert subset["kpi"]["total_cards"] < all_data["kpi"]["total_cards"]
    assert all(x["account_manager"] == params["manager"] for x in subset["alerts"])
    url = "/api/alerts/" + first["alert_id"] + "/ai-advice"
    api.post(url, json={"force_refresh": True}).raise_for_status()
    assert api.get(boot).json()["alerts"][0]["ai_mode"] == "offline_fallback"
    assert api.get(boot, params=params).json()["alerts"][0]["ai_mode"] == "offline_fallback"


