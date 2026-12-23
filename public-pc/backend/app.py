"""Public synthetic demo. Synthetic data only. Optional server-side, redacted chat."""
import csv, gzip, io, json, os, re
from datetime import date,datetime
from pathlib import Path
from time import perf_counter
from typing import Literal
import pandas as pd
import segno
from fastapi.concurrency import run_in_threadpool
from fastapi import FastAPI, Request, HTTPException, Query
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import Response
from . import consult, dialogue, db, retention_api, pc_page
from .core import advisor
from .core.risk_engine import POST, PRE, customer_profiles, overview
from .core.simulator import simulate
from .schemas import Question, Refresh, Rules, Send, Simulation, Update

advisor.KEY = dialogue.configured_key()
if advisor.KEY:
    advisor.MODEL = dialogue.MODEL

PUBLIC = os.getenv("TONGTONG_PUBLIC_ORIGIN", "http://127.0.0.1:8045").rstrip("/")
if PUBLIC != "http://127.0.0.1:8045" and not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?", PUBLIC):
    raise RuntimeError("TONGTONG_PUBLIC_ORIGIN 必须是 HTTPS 站点根地址")
app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
app.include_router(retention_api.router)
app.add_middleware(GZipMiddleware, minimum_size=600)

@app.middleware("http")
async def guest(request: Request, call_next):
    if len(request.url.query)>2048 or len(request.url.path)>230:
        return Response(status_code=414)
    if request.method in ("POST","PATCH"):
        size = request.headers.get("content-length","")
        if not size.isdecimal() or len(size)>6 or int(size)>65536:
            return Response(status_code=413)
        if request.headers.get("content-type","").split(";")[0].strip()!="application/json":
            return Response(status_code=415)
    r=await call_next(request)
    r.headers["Referrer-Policy"]="no-referrer"
    r.headers["X-Content-Type-Options"]="nosniff"
    r.headers["Content-Security-Policy"]="default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
    return r

@app.get('/api/network-info')
def network():
    return dict(mode='public',qr_url=PUBLIC+'/m',public_base_url=PUBLIC,lan_ip='',tunnel_running=False)

@app.post('/api/alerts/{alert_id}/ai-advice')
def advice(alert_id:str):
    with db.connect() as c:
        return dict(alert_id=alert_id,mode='offline_fallback',pii_sanitized=True,advice=advisor.template(find(c,alert_id)))

def seed(c, body):
    t = perf_counter()
    cards = simulate(body.card_count, body.ref_date, body.seed)
    return db.rebuild(c, body.ref_date, db.rules(c), cards, start=t)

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
    return wire(request, hit, "application/json")


def wire(request, parts, media, cache="private, no-store"):
    raw, compressed = parts
    headers = {"Vary": "Accept-Encoding", "Cache-Control": cache}
    if re.search(r"(?:^|,)\s*gzip\s*(?:,|$)", request.headers.get("accept-encoding", ""), re.I):
        headers["Content-Encoding"] = "gzip"
        raw = compressed
    return Response(raw, media_type=media, headers=headers)

@app.get("/api/dashboard/overview")
async def dashboard(request: Request, manager: str = ""):
    key = ("dashboard", manager, datetime.now().strftime("%Y%m%d%H%M"))
    return await cached_json(request, key, lambda c: overview(db.load(c), db.rules(c), manager))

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

def set_state(c, a, status):
    a = dict(a, status=status, updated_at=db.now())
    c.execute("INSERT OR REPLACE INTO states VALUES(?,?,?)", (a["alert_id"], status, a["updated_at"]))
    return a

def redact(text):
    return re.sub(r"\d{7,}", "****", text)

@app.patch("/api/alerts/{alert_id}/status")
def change(alert_id: str, body: Update):
    body = Update(status=body.status, operator="公开体验")
    with db.connect(True) as c:
        a = find(c, alert_id)
        cancel = int(body.status == "resolved" and a["status"] != "resolved" and
                     a["risk_type"] == PRE and "首次" in a["stage_tag"])
        a = set_state(c, a, body.status)
        db.audit(c, "status_changed", f"{alert_id} {body.status} 取消{cancel}条 {redact(body.note)}",
                 operator=redact(body.operator), role="manager")
        return dict(alert=a, cancelled_reminders=cancel)

@app.post("/api/notifications/send")
def send(body: Send):
    body = Send(alert_ids=body.alert_ids,channel=body.channel,recipient_role=body.recipient_role)
    items, skipped = [], 0
    webhook_res = {"dispatched": False, "reason": "not_configured"}
    with db.connect(True) as c:
        index = {a["alert_id"]: a for a in db.load(c)["alerts"]}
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

@app.get("/api/ingest/jobs")
def jobs():
    with db.connect() as c:
        return dict(items=[dict(x) for x in c.execute("SELECT * FROM jobs ORDER BY rowid DESC")])

@app.post("/api/ai/query")
async def query(body: Question, request: Request):
    origin = request.headers.get("origin", "")
    cross_site = request.headers.get("sec-fetch-site") == "cross-site"
    own_origin = not origin or origin in ("https://" + request.headers.get("host",""), "http://" + request.headers.get("host",""), PUBLIC)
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

@app.get("/api/qrcode.svg")
def qrcode_svg(url: str = Query(..., min_length=4, max_length=600)):
    if url != PUBLIC+"/m" and not url.startswith(PUBLIC+"/m?task="):
        raise HTTPException(400,"仅支持公开体验版派单链接")
    qr = segno.make(url, error="m")
    buf = io.BytesIO()
    qr.save(buf, kind="svg", scale=7, border=2, dark="#1D1D1F", light="#FFFFFF", xmldecl=False)
    return Response(buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "no-store"})


db.init()
with db.connect(True) as c:
    seed(c,Simulation(card_count=500000))
warm_mobile()

PAGES={"/assets/assistant.js": "frontend/assets/assistant.js", '/assets/story.js': 'frontend/assets/story.js', '/assets/summary.js': 'frontend/assets/summary.js', '/assets/first-paint.js': 'frontend/assets/first-paint.js', '/assets/pc-icons.js': 'frontend/assets/pc-icons.js', '/assets/portrait.js': 'frontend/assets/portrait.js', '/': 'frontend/index.html', '/assets/app.css': 'frontend/assets/app.css', '/assets/app.js': 'frontend/assets/app.js', '/assets/charts.js': 'frontend/assets/charts.js', '/assets/decision.css': 'frontend/assets/decision.css', '/assets/decision.js': 'frontend/assets/decision.js', '/assets/tongtong-mascot.svg': 'frontend/assets/tongtong-mascot.svg', '/assets/vendor/echarts-LICENSE.txt': 'frontend/assets/vendor/echarts-LICENSE.txt', '/assets/vendor/echarts-NOTICE.txt': 'frontend/assets/vendor/echarts-NOTICE.txt', '/assets/vendor/echarts.min.js': 'frontend/assets/vendor/echarts.min.js', '/assets/vendor/lucide-LICENSE.txt': 'frontend/assets/vendor/lucide-LICENSE.txt', '/assets/vendor/lucide.min.js': 'frontend/assets/vendor/lucide.min.js', '/assets/vendor/tailwindcss-LICENSE.txt': 'frontend/assets/vendor/tailwindcss-LICENSE.txt', '/assets/vendor/utilities.css': 'frontend/assets/vendor/utilities.css', '/assets/vendor/zrender-LICENSE.txt': 'frontend/assets/vendor/zrender-LICENSE.txt', '/m': 'h5/index.html', '/m/assets/mobile.css': 'h5/assets/mobile.css', '/m/assets/mobile.js': 'h5/assets/mobile.js', '/m/assets/tongtong-mascot.svg': 'h5/assets/tongtong-mascot.svg', '/m/assets/visits.css': 'h5/assets/visits.css', '/m/assets/visits.js': 'h5/assets/visits.js'}
TYPES={'.js':'application/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.txt':'text/plain'}
ROOT = Path(__file__).resolve().parent.parent
SHELL = pc_page.template(ROOT, PAGES)


def build_pc(c):
    # Use one read transaction for cards, rankings, portrait, receipts and badges.
    rules = db.rules(c)
    ov = pc_page.compact(overview(db.load(c), rules, ""))
    tasks = retention_api.dashboard(c)
    count = c.execute("SELECT count(*) FROM notifications").fetchone()[0]
    boot = dict(health=dict(ref_date=ov["ref_date"], llm_configured=bool(advisor.KEY)),
                rules=rules.model_dump(), overview=ov, retention=tasks,
                notifications=dict(total=count))
    # Only pristine synthetic examples may be cached by this browser. Never store receipts.
    pristine = tasks["demo"] and not tasks["recent"] and not count and not c.execute(
        "SELECT 1 FROM states UNION ALL SELECT 1 FROM visits LIMIT 1").fetchone()
    return pc_page.encode(SHELL, boot), pristine


def pc_snapshot():
    return db.read_cached(("pc-page", datetime.now().strftime("%Y%m%d%H%M")), build_pc)


pc_snapshot()


@app.api_route("/", methods=["GET", "HEAD"])
async def home(request: Request):
    content, pristine = await run_in_threadpool(pc_snapshot)
    cache = "private, max-age=90, must-revalidate" if pristine else "private, no-store"
    return wire(request, content, "text/html", cache)


@app.get("/api/pc/overview")
async def pc_overview(request: Request, manager: str = ""):
    key = ("pc-overview", manager, datetime.now().strftime("%Y%m%d%H%M"))
    return await cached_json(request, key, lambda c: pc_page.compact(overview(db.load(c), db.rules(c), manager)))


def plot_bundle():
    # Keep a single chart request without shipping renderers in the cold HTML.
    scripts = ("/assets/vendor/echarts.min.js", "/assets/charts.js")
    raw = b"\n;\n".join((ROOT / PAGES[url]).read_bytes() for url in scripts)
    return raw, gzip.compress(raw, compresslevel=6)


PLOTS = plot_bundle()


@app.api_route("/assets/pc-plots.js", methods=["GET", "HEAD"])
async def pc_plots(request: Request):
    return wire(request, PLOTS, TYPES[".js"], "private, max-age=86400")


def page_handler(name):
    file = ROOT / name
    content = file.read_bytes()
    kind = TYPES[file.suffix]
    if name in {"frontend/assets/vendor/echarts.min.js", "frontend/assets/story.js", "frontend/assets/assistant.js"}:
        parts = content, gzip.compress(content, compresslevel=6)
        async def compressed_asset(request: Request):
            return wire(request, parts, kind, "private, max-age=86400")
        return compressed_asset

    async def show():
        return Response(content, media_type=kind, headers={"Cache-Control":"no-cache"})
    return show


for url, name in PAGES.items():
    if url != '/':
        app.add_api_route(url, page_handler(name), methods=['GET','HEAD'])
app.add_api_route('/m/',page_handler(PAGES['/m']),methods=['GET','HEAD'])
