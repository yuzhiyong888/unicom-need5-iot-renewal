import atexit
import csv
import gzip
from datetime import datetime
from urllib.parse import urlsplit
import io
import json
import os
import re
import shutil
import socket
import subprocess
import threading
from contextlib import asynccontextmanager
from datetime import date
from time import perf_counter
from typing import Literal

import httpx
import pandas as pd
import segno
from fastapi.concurrency import run_in_threadpool
from fastapi import BackgroundTasks, FastAPI, Request, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from . import consult, dialogue, db, retention_api, mobile_gateway
from .core import advisor, cleaner
from .core.risk_engine import POST, PRE, customer_profiles, overview
from .core.simulator import simulate
from .schemas import Demo, Question, Refresh, Rules, Send, Simulation, Update, WebhookConfig

external_key = dialogue.configured_key()
if external_key:
    advisor.KEY = external_key
    advisor.BASE = "https://api.deepseek.com"
    advisor.MODEL = dialogue.MODEL
del external_key

PORT = int(os.getenv("DEMO_PORT", "8000"))
FRONT = db.ROOT / "frontend"
H5_DIR = db.ROOT / "h5"


def seed(c, body):
    t = perf_counter()
    cards = simulate(body.card_count, body.ref_date, body.seed)
    return db.rebuild(c, body.ref_date, db.rules(c), cards, start=t)


@asynccontextmanager
async def lifespan(app):
    (FRONT / "assets").mkdir(parents=True, exist_ok=True)
    (H5_DIR / "assets").mkdir(parents=True, exist_ok=True)
    db.init()
    with db.connect(True) as c:
        if not c.execute("SELECT 1 FROM cards LIMIT 1").fetchone():
            seed(c, Simulation(card_count=500000 if os.getenv('DEMO_500K') == '1' else 50000))
    await run_in_threadpool(warm_mobile)
    try:
        yield
    finally:
        db.close_reader()
        _tunnel.stop(clear_db=False)


app = FastAPI(title="物联网存量客户续约风险 AI 画像与智能预警系统", lifespan=lifespan)
app.include_router(retention_api.router)
app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def qr_origins():
    # Two optional *public addresses* only. Never serve environment files.
    try:
        links=json.loads((FRONT / "assets/qr-origins.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        links={}
    if not isinstance(links,dict):
        links={}
    origins={}
    for key in ("live","cloud"):
        url=os.getenv("TONGTONG_"+key.upper()+"_ORIGIN", links.get(key))
        if isinstance(url,str) and re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?", url):
            origins[key]=url.rstrip("/")
    return origins


QR_ORIGINS = qr_origins()


@app.get("/assets/qr-origins.json", include_in_schema=False)
def qr_configuration():
    return QR_ORIGINS


app.mount("/assets", StaticFiles(directory=FRONT / "assets", check_dir=False), name="assets")
app.mount("/m/assets", StaticFiles(directory=H5_DIR / "assets", check_dir=False), name="h5_assets")


@app.get("/")
def index():
    path = FRONT / "index.html"
    if path.exists():
        return FileResponse(path)
    return {"message": "PC 管理后台尚未部署"}


@app.get("/m")
@app.get("/m/")
def mobile():
    path = H5_DIR / "index.html"
    if path.exists():
        return FileResponse(path)
    return {"message": "独立 H5 移动端尚未部署"}


@app.get("/api/health")
def health():
    with db.connect() as c:
        return dict(status="ok", project="unicom-need5-sim-risk-platform", llm_configured=bool(advisor.KEY),
                    llm_model=advisor.MODEL, offline_fallback=advisor.FALLBACK,
                    total_cards=db.get(c, "count"), ref_date=db.get(c, "ref"))


def encode_payload(data):
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    return raw, gzip.compress(raw, compresslevel=3)


def warm_mobile():
    db.read_cached(("mobile", ""), lambda c: encode_payload(mobile_payload(c, "")))


async def cached_json(request, key, build):
    # Cache the wire representation too. GZipMiddleware skips precompressed bodies.
    hit = db.peek(key)
    if hit is None:
        hit = await run_in_threadpool(db.read_cached, key, lambda c: encode_payload(build(c)))
    raw, compressed = hit
    headers = {"Vary": "Accept-Encoding", "Cache-Control": "private, no-store"}
    if re.search(r"(?:^|,)\s*gzip\s*(?:,|$)", request.headers.get("accept-encoding", ""), re.I):
        headers["Content-Encoding"] = "gzip"
        raw = compressed
    return Response(raw, media_type="application/json", headers=headers)


@app.get("/api/dashboard/overview")
async def dashboard(request: Request, manager: str = "", ref_date: date | Literal[""] = ""):
    key = ("dashboard", manager, str(ref_date), datetime.now().strftime("%Y%m%d%H%M"))
    return await cached_json(request, key, lambda c: overview(db.load(c, ref_date), db.rules(c), manager))


@app.get("/api/h5/bootstrap")
async def h5_bootstrap(request: Request, manager: str = ""):
    return await cached_json(request, ("mobile", manager), lambda c: mobile_payload(c, manager))


def mobile_payload(c, manager):
    snap = db.load(c)
    rules = db.rules(c)
    ov = overview(snap, rules, manager)
    rows = [a for a in snap["alerts"] if a["severity"] != "medium"]
    if manager and manager != "all":
        rows = [a for a in rows if a["account_manager"] == manager]
    cached_ai = {
        r["alert_id"]: json.loads(r["advice"])
        for r in c.execute("SELECT alert_id, advice FROM details WHERE advice IS NOT NULL AND advice != ''")
    }
    # Balanced per-line top alerts + resolved items so client-side filter switching is 0ms
    picked, seen = [], set()
    for rt in (POST, PRE, "grace_expire"):
        line_rows = [a for a in rows if a["risk_type"] == rt and a["status"] != "resolved"]
        line_rows.sort(key=lambda x: (-x["priority_score"], -x["at_risk_revenue"]))
        for a in line_rows[:20]:
            if a["alert_id"] not in seen:
                seen.add(a["alert_id"])
                picked.append(a)
    resolved_rows = [a for a in rows if a["status"] == "resolved"]
    resolved_rows.sort(key=lambda x: (-x["priority_score"], -x["at_risk_revenue"]))
    for a in resolved_rows[:20]:
        if a["alert_id"] not in seen:
            seen.add(a["alert_id"])
            picked.append(a)
    picked.sort(key=lambda x: (-x["priority_score"], -x["at_risk_revenue"]))
    compact_alerts = []
    for a in picked:
        cached = cached_ai.get(a["alert_id"])
        adv = cached["advice"] if cached and isinstance(cached.get("advice"), dict) else advisor.template(a)
        mode = cached.get("mode", "instant_local") if cached else "instant_local"
        compact_alerts.append(dict(
            alert_id=a["alert_id"],
            customer_name=a["customer_name"],
            account_id=a["account_id"],
            account_manager=a["account_manager"],
            industry=a["industry"],
            risk_type=a["risk_type"],
            severity=a["severity"],
            stage_tag=a["stage_tag"],
            card_count=a["card_count"],
            metric_primary=a["metric_primary"],
            metric_unit=a["metric_unit"],
            at_risk_revenue=a["at_risk_revenue"],
            priority_score=a["priority_score"],
            reason_tags=a["reason_tags"],
            status=a["status"],
            ai_mode=mode,
            instant_advice=dict(
                call_script=adv.get("call_script", ""),
                customer_sms=adv.get("customer_sms", ""),
                financial_tip=adv.get("financial_tip", ""),
            ),
        ))
    custs = customer_profiles(snap, manager=manager)[:25]
    k = ov["kpi"]
    return dict(
        ref_date=ov["ref_date"],
        managers=ov["managers"],
        kpi=dict(
            pending_alerts=k["pending_alerts"],
            total_at_risk_revenue=k["total_at_risk_revenue"],
            resolved_alerts=k["resolved_alerts"],
            total_cards=k["total_cards"],
        ),
        alerts=compact_alerts,
        customers=custs,
    )


def find(c, alert_id):
    for a in db.load(c)["alerts"]:
        if a["alert_id"] == alert_id:
            return a
    raise HTTPException(404, "预警单不存在或已失效")


def filtered(c, risk_type, severity="", status="", stage_tag="", manager="", search=""):
    rows = list(db.load(c)["alerts"])
    for key, value in dict(risk_type=risk_type, severity=severity, status=status, account_manager=manager).items():
        if value and value != "all":
            rows = [a for a in rows if a[key] == value]
    if stage_tag == "actionable":
        rows = [a for a in rows if a["severity"] != "medium" and a["status"] != "resolved"]
    elif re.fullmatch(r"T-\d+", stage_tag):
        pattern = re.compile(re.escape(stage_tag) + r"(?!\d)")
        rows = [a for a in rows if pattern.match(a["stage_tag"])]
    elif stage_tag and stage_tag != "all":
        rows = [a for a in rows if stage_tag in a["stage_tag"]]
    if search:
        rows = [a for a in rows if any(search.lower() in a[k].lower() for k in
                ("customer_id", "account_id", "customer_name", "account_manager", "industry", "alert_id"))]
    # Observation cards remain discoverable through explicit filters.
    if severity != "medium" and not (stage_tag and stage_tag != "all"):
        rows = [a for a in rows if not (a["risk_type"] == PRE and a["severity"] == "medium")]
    return rows


@app.get("/api/alerts")
def alerts(risk_type: str = "all", severity: str = "", status: str = "", stage_tag: str = "",
           manager: str = "", search: str = "", sort_by: str = "priority_score",
           page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=1000)):
    with db.connect() as c:
        rows = filtered(c, risk_type, severity, status, stage_tag, manager, search)
    if sort_by not in ("priority_score", "risk_score", "at_risk_revenue", "card_count"):
        sort_by = "priority_score"
    rows.sort(key=lambda a: a[sort_by], reverse=True)
    return dict(total=len(rows), page=page, page_size=page_size, items=rows[(page-1)*page_size:page*page_size])


@app.get("/api/alerts/{alert_id}")
def detail(alert_id: str):
    with db.connect() as c:
        a = find(c, alert_id)
        payload, advice = c.execute("SELECT payload,advice FROM details WHERE alert_id=?", (alert_id,)).fetchone()
        d = json.loads(payload)
        ref = pd.Period(db.get(c, "ref"), "M")
        history = [] if db.public_demo.get() else [dict(x) for x in c.execute("SELECT * FROM notifications WHERE alert_id=? ORDER BY notification_id DESC", (alert_id,))]
        threshold = db.rules(c).postpaid_threshold_pct
        demo = db.get(c, "source", "simulate") == "simulate"
    trend = []
    for i, factor in enumerate([.68, .76, .72, .84, .91, 1.]):
        known = demo or i == 5
        trend.append(dict(month=str(ref - (5-i)), used_gb=round(d["used_gb"] * factor, 8) if known else None,
                          active_cards=round(d["active_cards"] * (.9 + i * .02)) if known else None,
                          overage_risk=bool(known and a["risk_type"] == POST and a["metric_primary"] * factor >= threshold)))
    return dict(alert=dict(a, instant_advice=advisor.template(a)), sample_cards=d["sample_cards"], monthly_trend=trend, notifications=history,
                ai_advice=json.loads(advice) if advice else None)


@app.post("/api/alerts/{alert_id}/ai-advice")
async def advice(alert_id: str, body: Refresh = Refresh()):
    with db.connect() as c:
        a = find(c, alert_id)
        cached = c.execute("SELECT advice FROM details WHERE alert_id=?", (alert_id,)).fetchone()[0]
        version = db.get(c, "version")
        if cached and not body.force_refresh:
            return json.loads(cached)
    if db.public_demo.get():
        return dict(alert_id=alert_id, mode="offline_fallback", pii_sanitized=True, advice=advisor.template(a))
    result = await advisor.advise(a)
    with db.connect(True) as c:
        if version == db.get(c, "version"):
            c.execute("UPDATE details SET advice=? WHERE alert_id=?", (json.dumps(result), alert_id))
        db.audit(c, "ai_advice", alert_id + " " + result["mode"])
    return result


def set_state(c, a, status):
    a = dict(a, status=status, updated_at=db.now())
    c.execute("INSERT OR REPLACE INTO states VALUES(?,?,?)", (a["alert_id"], status, a["updated_at"]))
    return a


def redact(text):
    return re.sub(r"\d{7,}", "****", text)


@app.patch("/api/alerts/{alert_id}/status")
def change(alert_id: str, body: Update):
    if db.public_demo.get():
        if body.status != "resolved":
            raise HTTPException(403, "公网演示仅支持确认消警")
        body = Update(status="resolved", operator="移动演示")
    with db.connect(True) as c:
        a = find(c, alert_id)
        cancel = int(body.status == "resolved" and a["status"] != "resolved" and
                     a["risk_type"] == PRE and "首次" in a["stage_tag"])
        a = set_state(c, a, body.status)
        db.audit(c, "status_changed", f"{alert_id} {body.status} 取消{cancel}条 {redact(body.note)}",
                 operator=redact(body.operator), role="manager")
        return dict(alert=a, cancelled_reminders=cancel)


def _mask_url(url: str) -> str:
    if not url:
        return ""
    if len(url) <= 28:
        return url[:10] + "****"
    return url[:24] + "****" + url[-6:]


def _detect_provider(url: str, declared: str) -> str:
    if declared and declared != "auto":
        return declared
    low = (url or "").lower()
    if "feishu" in low or "larksuite" in low:
        return "feishu"
    if "dingtalk" in low:
        return "dingtalk"
    return "wecom"


def default_webhook():
    return WebhookConfig(h5_base_url=f"http://127.0.0.1:{PORT}").model_dump()


def mobile_origin(cfg):
    url = urlsplit(cfg.get("h5_base_url") or f"http://127.0.0.1:{PORT}")
    if url.scheme not in ("http", "https") or not url.hostname:
        return f"http://127.0.0.1:{PORT}"
    host = url.hostname
    if ":" in host:
        host = f"[{host}]"
    return f"{url.scheme}://{host}" + (f":{url.port}" if url.port else "")


def _dispatch_webhook(cfg: dict, title: str, text: str) -> dict:
    url = (cfg or {}).get("url", "").strip()
    if not (cfg or {}).get("enabled") or not url:
        return {"dispatched": False, "reason": "not_configured"}
    if not (url.startswith("https://") or url.startswith("http://127.0.0.1") or url.startswith("http://localhost")):
        return {"dispatched": False, "reason": "invalid_url"}
    provider = _detect_provider(url, cfg.get("provider", "auto"))
    if provider == "feishu":
        payload = {"msg_type": "text", "content": {"text": f"{title}\n{text}"}}
    elif provider == "dingtalk":
        payload = {"msgtype": "text", "text": {"content": f"{title}\n{text}"}}
    else:
        payload = {"msgtype": "text", "text": {"content": f"{title}\n{text}"}}
    try:
        r = httpx.post(url, json=payload, timeout=4.0)
        ok = r.is_success
        try:
            reply = r.json()
        except ValueError:
            reply = None
        if isinstance(reply, dict):
            # Chat robots can return HTTP 200 even when the message is rejected.
            ok = ok and all(str(reply[k]) == "0" for k in ("code", "errcode", "StatusCode") if k in reply)
        return {"dispatched": ok, "status_code": r.status_code, "provider": provider,
                "reason": "" if ok else "机器人未确认接收"}
    except Exception as exc:
        return {"dispatched": False, "provider": provider, "reason": type(exc).__name__}


@app.post("/api/notifications/send")
def send(body: Send):
    if db.public_demo.get():
        body = Send(alert_ids=body.alert_ids[:1], channel="sms", recipient_role="customer")
    items, skipped = [], 0
    webhook_res = {"dispatched": False, "reason": "not_configured"}
    with db.connect(True) as c:
        index = {a["alert_id"]: a for a in db.load(c)["alerts"]}
        wh_cfg = db.get(c, "webhook", default_webhook())
        roles = ["manager", "customer"] if body.recipient_role == "both" else [body.recipient_role]
        for aid in body.alert_ids:
            if aid not in index:
                raise HTTPException(404, "预警单不存在")
            a = index[aid]
            if a["status"] == "resolved" or a["severity"] == "medium":
                skipped += len(roles)
                continue
            draft = advisor.template(a)
            stage = ("second" if a["severity"] == "critical" else "first") if a["risk_type"] == PRE else "cycle"
            for role in roles:
                internal = role == "manager"
                recipient = a["account_manager"] if internal else a["customer_name"]
                content = redact(body.custom_content) or draft["manager_brief" if internal else "customer_sms"]
                cur = c.execute("INSERT OR IGNORE INTO notifications VALUES(NULL,?,?,?,?,?,?,?,?)",
                    (aid, stage, body.channel, role, recipient, content, "sent", db.now()))
                if cur.rowcount:
                    items.append(dict(c.execute("SELECT * FROM notifications WHERE notification_id=?", (cur.lastrowid,)).fetchone()))
                    if a["status"] == "pending":
                        set_state(c, a, "notified")
                else:
                    skipped += 1
        if items and not db.public_demo.get() and wh_cfg.get("enabled") and wh_cfg.get("url"):
            first = items[0]
            h5_link = f"{mobile_origin(wh_cfg)}/m?alert_id={first['alert_id']}"
            webhook_res = _dispatch_webhook(
                wh_cfg,
                f"【中国联通 · 通通助手风险预警】已触发 {len(items)} 条聚合提醒",
                f"请在通通助手核查风险并登记处置结果。\n移动处置入口：{h5_link}",
            )
        db.audit(c, "simulated_send", f"{body.channel} 下发{len(items)}条，拦截{skipped}条，Webhook={webhook_res.get('dispatched')}")
    return dict(sent_count=len(items), dedup_skipped=skipped, items=items, webhook=webhook_res)


@app.get("/api/notifications")
def notifications(page: int = Query(1, ge=1), page_size: int = Query(30, ge=1, le=1000),
                  manager: str = "", search: str = ""):
    # Bucket by current alert before paginating so manager totals match the displayed rows.
    with db.connect() as c:
        current = db.cached(c, "notification-alerts", lambda: {
            a["alert_id"]: a for a in db.load(c)["alerts"]
        })
        needle = search.strip().casefold()
        offset = (page - 1) * page_size
        if not needle and not manager:
            rows = c.execute("SELECT * FROM notifications ORDER BY notification_id DESC LIMIT ? OFFSET ?",
                             (page_size, offset))
            return dict(total=c.execute("SELECT count(*) FROM notifications").fetchone()[0],
                        items=[dict(row, available=row["alert_id"] in current) for row in rows])
        items, total = [], 0
        for row in c.execute("SELECT * FROM notifications ORDER BY notification_id DESC"):
            alert = current.get(row["alert_id"], {})
            if manager and alert.get("account_manager") != manager:
                continue
            if needle and not any(needle in str(value or "").casefold() for value in (
                row["recipient_masked"], row["alert_id"], alert.get("customer_name"),
                alert.get("account_id"), alert.get("account_manager"), alert.get("industry")
            )):
                continue
            if offset <= total < offset + page_size:
                items.append(dict(row, available=bool(alert)))
            total += 1
    return dict(total=total, items=items)


@app.get("/api/rules")
def rules():
    with db.connect() as c:
        return db.rules(c)


@app.put("/api/rules")
def update_rules(background: BackgroundTasks, body: dict):
    background.add_task(warm_mobile)
    with db.connect(True) as c:
        try:
            config = Rules(**(db.rules(c).model_dump() | body))
        except ValidationError as exc:
            raise HTTPException(422, exc.errors()[0]["msg"]) from exc
        return db.rebuild(c, db.get(c, "ref"), config)


@app.post("/api/ingest/preview-columns")
def preview(file: UploadFile):
    try:
        raw = cleaner.read(file, 5)
        fields = cleaner.mapping(raw.columns, df=raw)
        rows = cleaner.preview(raw, fields)
    except Exception as exc:
        raise HTTPException(422, "无法解析文件，请检查 CSV/XLSX 格式") from exc
    with db.connect(True) as c:
        db.audit(c, "preview", "文件脱敏预览", sum(int(raw[k].ne("").sum()) for k,v in fields.items() if v in cleaner.PII))
    return dict(columns=list(raw.columns), preview_rows=rows, suggested_mapping={v: k for k, v in fields.items()})


@app.post("/api/ingest/upload")
def upload(background: BackgroundTasks, file: UploadFile, mapping_json: str = Form("")):
    background.add_task(warm_mobile)
    t = perf_counter()
    try:
        custom = json.loads(mapping_json or "{}")
        if not isinstance(custom, dict):
            raise ValueError
        cards, quality = cleaner.clean(cleaner.read(file), custom)
    except Exception as exc:
        msg = str(exc) if type(exc) is ValueError and str(exc).startswith(("缺少", "没有", "同一", "映射", "多个")) else "文件内容或字段映射无效"
        raise HTTPException(422, msg) from exc
    with db.connect(True) as c:
        return db.rebuild(c, db.get(c, "ref"), db.rules(c), cards, "upload", quality, t)


@app.post("/api/ingest/simulate")
def simulate_api(background: BackgroundTasks, body: Simulation):
    background.add_task(warm_mobile)
    with db.connect(True) as c:
        return seed(c, body)


@app.get("/api/ingest/jobs")
def jobs():
    with db.connect() as c:
        return dict(items=[dict(x) for x in c.execute("SELECT * FROM jobs ORDER BY rowid DESC")])


@app.post("/api/ingest/trigger-auto-demo")
def trigger(body: Demo):
    with db.connect(True) as c:
        if body.scenario == "captcha_blocked":
            return db.job(c, "auto", "captcha_blocked", 0, 0, 0, "检测到验证码，自动采集已暂停，请人工接管上传")
        return db.job(c, "auto", "success", db.get(c, "count"), 0, 0, "模拟25日定时采集成功")


@app.post("/api/ai/query")
async def query(body: Question, request: Request):
    origin = request.headers.get("origin", "")
    cross_site = request.headers.get("sec-fetch-site") == "cross-site"
    own_origin = not origin or origin in ("https://" + request.headers.get("host",""), "http://" + request.headers.get("host",""), QR_ORIGINS.get("live"))
    key = advisor.KEY if body.online and own_origin and not cross_site else ""
    result = await run_in_threadpool(consult.answer_local, body, bool(key))
    context = result.pop("_context", None)
    return await dialogue.complete(result, context, body.conversation, key)


@app.get("/api/audit/logs")
def logs(limit: int = Query(50, ge=1, le=1000)):
    with db.connect() as c:
        return dict(items=[dict(x) for x in c.execute("SELECT * FROM audit_logs ORDER BY log_id DESC LIMIT ?", (limit,))])


@app.get("/api/export/alerts")
def export(risk_type: str = "all", manager: str = ""):
    with db.connect(True) as c:
        rows = filtered(c, risk_type, manager=manager)
        db.audit(c, "export", f"导出脱敏预警{len(rows)}条")
    output = io.StringIO()
    writer = csv.writer(output)
    keys = "alert_id customer_name account_id account_manager risk_type severity stage_tag card_count at_risk_revenue status".split()
    writer.writerow(keys)
    for a in rows:
        values = [str(a[k]) for k in keys]
        writer.writerow(["'" + v if v.lstrip().startswith(("=", "+", "-", "@")) else v for v in values])
    return Response(output.getvalue().encode("utf-8-sig"), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="alerts.csv"'})


@app.get("/api/customers")
async def customers(request: Request, manager: str = "", search: str = "", page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=200)):
    def build(c):
        rows = db.cached(c, ("profiles", manager, search), lambda: customer_profiles(db.load(c), manager, search))
        return dict(total=len(rows), page=page, page_size=page_size, items=rows[(page - 1) * page_size : page * page_size])
    return await cached_json(request, ("customers", manager, search, page, page_size), build)


@app.post("/api/ingest/upload-contacts")
def upload_contacts(background: BackgroundTasks, file: UploadFile):
    background.add_task(warm_mobile)
    t = perf_counter()
    try:
        mapping_df, masked_cnt = cleaner.clean_contacts(cleaner.read(file))
    except Exception as exc:
        msg = str(exc) if isinstance(exc, ValueError) else "归属表格式无法解析"
        raise HTTPException(422, msg) from exc
    matched_cards = 0
    matched_rules = 0
    with db.connect(True) as c:
        for row in mapping_df.itertuples(index=False):
            where_col, where_val = ("account_id", row.account_id) if row.account_id else ("customer_id", row.customer_id)
            sets = ["account_manager=?"]
            params = [row.account_manager]
            if row.manager_phone:
                sets.append("manager_phone=?")
                params.append(row.manager_phone)
            if row.customer_contact:
                sets.append("customer_contact=?")
                params.append(row.customer_contact)
            if row.industry:
                sets.append("industry=?")
                params.append(row.industry)
            if row.customer_name:
                sets.append("customer_name=?")
                params.append((row.industry or "通用物联网") + row.customer_name)
            params.append(where_val)
            cur = c.execute(f"UPDATE cards SET {', '.join(sets)} WHERE {where_col}=?", params)
            if cur.rowcount:
                matched_rules += 1
                matched_cards += cur.rowcount
        if matched_cards:
            db.put(c, "source", "upload")
        res = db.rebuild(c, db.get(c, "ref"), db.rules(c), start=t)
        db.audit(c, "contacts_merged", f"双表关联更新 {matched_rules} 账户 / {matched_cards} 张卡归属", masked_cnt)
    return dict(
        matched_accounts=matched_rules,
        matched_cards=matched_cards,
        masked_fields_count=masked_cnt,
        recalc_ms=res["recalc_ms"],
        overview=res["overview"],
    )


@app.get("/api/ingest/contacts-template")
def contacts_template():
    output = io.StringIO()
    w = csv.writer(output)
    w.writerow(["运营商账户ID", "客户经理", "客户经理电话", "客户联系人电话", "所属行业", "客户名称"])
    w.writerow(["TEST00000001", "张伟(郑州东区)", "18603718801", "13017652201", "冷链物流", "郑州某冷链示例企业"])
    w.writerow(["ACC_0001", "李娜(航空港区)", "18603718802", "13017652202", "智慧表计", "航空港某水务示例企业"])
    return Response(output.getvalue().encode("utf-8-sig"), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="unicom_contacts_template.csv"'})


@app.get("/api/webhook")
def get_webhook():
    with db.connect() as c:
        cfg = db.get(c, "webhook", default_webhook())
    return dict(
        enabled=bool(cfg.get("enabled")),
        configured=bool(cfg.get("url")),
        url_masked=_mask_url(cfg.get("url", "")),
        provider=cfg.get("provider", "auto"),
        h5_base_url=cfg.get("h5_base_url", f"http://127.0.0.1:{PORT}"),
    )


@app.put("/api/webhook")
def save_webhook(body: WebhookConfig):
    with db.connect(True) as c:
        prev = db.get(c, "webhook", default_webhook())
        final_url = body.url.strip() or prev.get("url", "")
        if not body.enabled and not body.url.strip():
            final_url = prev.get("url", "")
        h5_base = body.h5_base_url.strip() if "h5_base_url" in body.model_fields_set else prev["h5_base_url"]
        if body.enabled and not final_url:
            raise HTTPException(422, "请先填写 Webhook 地址")
        cfg = dict(enabled=body.enabled, url=final_url, provider=body.provider,
                   h5_base_url=h5_base or f"http://127.0.0.1:{PORT}")
        try:
            parsed = urlsplit(cfg["h5_base_url"])
            if not parsed.hostname or parsed.scheme not in ("http", "https") or parsed.port == 0:
                raise ValueError
        except ValueError as exc:
            raise HTTPException(422, "请填写完整有效的 H5 访问基地址") from exc
        db.put(c, "webhook", cfg)
        db.audit(c, "webhook_updated", f"enabled={cfg['enabled']} provider={cfg['provider']}")
    return dict(enabled=cfg["enabled"], configured=bool(cfg["url"]), url_masked=_mask_url(cfg["url"]),
                provider=cfg["provider"], h5_base_url=cfg["h5_base_url"])


@app.post("/api/webhook/test")
def test_webhook():
    with db.connect(True) as c:
        cfg = db.get(c, "webhook", default_webhook())
        res = _dispatch_webhook(
            cfg,
            "【中国联通 · 通通助手】Webhook 连通性测试成功",
            f"当前系统已接入真实推送通道，移动处置端：{mobile_origin(cfg)}/m",
        )
        db.audit(c, "webhook_test", json.dumps(res, ensure_ascii=False))
    return res


def _detect_lan_ip() -> str:
    """Prefer real Wi-Fi/Ethernet LAN IPv4 over virtual TUN/WSL/Tailscale adapters."""
    candidates = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "169.254.")) and ip not in candidates:
                candidates.append(ip)
    except Exception:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("223.5.5.5", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith(("127.", "169.254.")) and ip not in candidates:
                candidates.append(ip)
    except Exception:
        pass

    def score(ip: str) -> int:
        if ip.startswith("192.168."):
            return 0
        if ip.startswith("10."):
            return 1
        if ip.startswith(("172.18.", "172.19.", "172.20.", "172.21.", "172.22.", "172.23.", "172.24.", "172.25.", "172.26.", "172.27.", "172.28.", "172.29.", "172.30.", "172.31.")):
            return 5  # Usually WSL / Docker / TUN virtual bridges
        if ip.startswith("100."):
            return 4  # CGNAT / Tailscale
        return 2

    if candidates:
        candidates.sort(key=score)
        return candidates[0]
    return "127.0.0.1"


ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
TUNNEL_URL_RE = re.compile(r"(?:https?://)?([a-z0-9][a-z0-9.-]*\.(?:lhr\.life|trycloudflare\.com))", re.I)


class _PublicTunnelManager:
    """On-demand zero-install HTTPS public tunnel (via built-in OpenSSH -> localhost.run)
    for roadshow/recording QR scans across 4G/5G without requiring the same Wi-Fi."""

    def __init__(self):
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        self._public_url = ""
        self._error = ""
        self._ready = threading.Event()
        self._gateway = None

    def available(self) -> bool:
        return bool(shutil.which("ssh"))

    def is_running(self) -> bool:
        with self._lock:
            if self._proc is not None and self._proc.poll() is not None:
                self._proc = None
                self._public_url = ""
            return self._proc is not None and bool(self._public_url)

    def current_url(self) -> str:
        with self._lock:
            if self._proc is not None and self._proc.poll() is not None:
                self._proc = None
                self._public_url = ""
            return self._public_url if self._proc is not None else ""

    def _reader(self, proc: subprocess.Popen):
        try:
            assert proc.stdout is not None
            for raw in proc.stdout:
                line = ANSI_RE.sub("", raw).strip()
                if not line:
                    continue
                m = TUNNEL_URL_RE.search(line)
                if m:
                    host = m.group(1).lower()
                    if host.startswith(("admin.", "api.", "www.")):
                        continue
                    url = f"https://{host}"
                    changed = False
                    with self._lock:
                        if self._proc is proc and self._public_url != url:
                            self._public_url = url
                            self._error = ""
                            changed = True
                    self._ready.set()
                    if changed:
                        try:
                            with db.connect(True) as c:
                                db.put(c, "public_base_url", url)
                        except Exception:
                            pass
        except Exception as exc:
            with self._lock:
                if self._proc is proc and not self._public_url:
                    self._error = str(exc)
        finally:
            with self._lock:
                if self._proc is proc and proc.poll() is not None and not self._public_url:
                    self._error = self._error or "公网临时通道连接提前中断，请重试"
            self._ready.set()

    def start(self, port: int = 8000, timeout: float = 18.0) -> str:
        ssh_exe = shutil.which("ssh")
        if not ssh_exe:
            raise RuntimeError("当前系统未检测到 ssh 客户端，无法自动建立公网临时通道")
        with self._lock:
            if self._proc is not None and self._proc.poll() is None and self._public_url:
                return self._public_url
            self._stop_locked()
            self._public_url = ""
            self._error = ""
            self._ready.clear()
            self._gateway, port = mobile_gateway.listen(app)
            cmd = [
                ssh_exe,
                "-o", "StrictHostKeyChecking=no",
                "-o", f"UserKnownHostsFile={os.devnull}",
                "-o", "BatchMode=yes",
                "-o", "ServerAliveInterval=25",
                "-o", "ServerAliveCountMax=3",
                "-o", "ConnectTimeout=10",
                "-R", f"80:127.0.0.1:{port}",
                "nokey@localhost.run",
            ]
            kwargs = dict(
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                stdin=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
            if os.name == "nt" and hasattr(subprocess, "CREATE_NO_WINDOW"):
                kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
            try:
                proc = subprocess.Popen(cmd, **kwargs)
            except OSError:
                self._stop_locked()
                raise
            self._proc = proc
            threading.Thread(target=self._reader, args=(proc,), daemon=True).start()

        self._ready.wait(timeout=timeout)
        with self._lock:
            if self._proc is not None and self._proc.poll() is None and self._public_url:
                url = self._public_url
            else:
                err = self._error or "建立公网临时通道超时，请确认网络畅通后重试"
                self._stop_locked()
                raise RuntimeError(err)
        with db.connect(True) as c:
            db.put(c, "public_base_url", url)
            db.audit(c, "tunnel_started", url)
        return url

    def _stop_locked(self):
        if self._gateway:
            self._gateway.should_exit = True
            self._gateway = None
        proc = self._proc
        self._proc = None
        self._public_url = ""
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def stop(self, clear_db: bool = True):
        with self._lock:
            self._stop_locked()
        if clear_db:
            try:
                with db.connect(True) as c:
                    cur = (db.get(c, "public_base_url", "") or "").strip()
                    if not cur or ".lhr.life" in cur or ".trycloudflare.com" in cur:
                        db.put(c, "public_base_url", "")
                    db.audit(c, "tunnel_stopped", "closed_public_tunnel")
            except Exception:
                pass


_tunnel = _PublicTunnelManager()
atexit.register(_tunnel.stop, False)


@app.get("/api/network-info")
def network_info():
    lan_ip = _detect_lan_ip()
    lan_url = f"http://{lan_ip}:{PORT}/m"
    tunnel_url = _tunnel.current_url()
    tunnel_running = bool(tunnel_url)
    with db.connect() as c:
        public_base = (db.get(c, "public_base_url", "") or "").strip().rstrip("/")
    # Ignore stale ephemeral tunnel URLs from an earlier process after restart
    if not tunnel_running and (".lhr.life" in public_base or ".trycloudflare.com" in public_base):
        public_base = ""
    if tunnel_running:
        public_base = tunnel_url
    qr_url = f"{public_base}/m" if public_base else lan_url
    return dict(
        lan_ip=lan_ip,
        port=PORT,
        lan_url=lan_url,
        public_base_url=public_base,
        qr_url=qr_url,
        mode="public" if public_base else "lan",
        tunnel_running=tunnel_running,
        tunnel_available=_tunnel.available(),
        tunnel_url=tunnel_url,
    )


@app.post("/api/tunnel/start")
def start_public_tunnel():
    with db.connect() as c:
        if db.get(c, "source") != "simulate" or db.get(c, "webhook", {}).get("enabled"):
            raise HTTPException(409, "请使用模拟卡表并关闭真实机器人后再开启临时演示")
    try:
        _tunnel.start(port=PORT)
    except Exception as exc:
        raise HTTPException(502, str(exc)) from exc
    return network_info()


@app.post("/api/tunnel/stop")
def stop_public_tunnel():
    _tunnel.stop(clear_db=True)
    return network_info()


@app.put("/api/network-info")
def save_network_info(body: dict):
    raw = str(body.get("public_base_url", "") or "").strip().rstrip("/")
    if raw and not raw.startswith(("http://", "https://")):
        raise HTTPException(422, "公网访问地址必须以 http:// 或 https:// 开头")
    if raw.endswith("/m"):
        raw = raw[:-2].rstrip("/")
    with db.connect(True) as c:
        db.put(c, "public_base_url", raw)
        db.audit(c, "public_url_updated", raw or "reset_to_lan")
    return network_info()


@app.get("/api/qrcode.svg")
def qrcode_svg(url: str = Query(..., min_length=4, max_length=600)):
    qr = segno.make(url, error="m")
    buf = io.BytesIO()
    qr.save(buf, kind="svg", scale=7, border=2, dark="#1D1D1F", light="#FFFFFF", xmldecl=False)
    return Response(buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "no-store"})
