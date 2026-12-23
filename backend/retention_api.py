"""Worklists, evidence and append-only outcomes for PC and mobile."""
from collections import Counter
from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from . import db
from .core.retention import FINAL, OUTCOMES, PLANS, SCRIPTS, SEGMENTS, batch, book
from .core.risk_engine import POST, PRE

router = APIRouter(prefix="/api/retention")


class Visit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    seq: int = Field(ge=0)
    outcome: str
    strategy: str
    amount: int = Field(0, ge=0, le=1000000000)
    next_date: date | None = None
    channel: Literal["PC", "H5"]
    resolve_id: str = ""


def summary(rows):
    finished = [x for x in rows if x["done"]]
    touched = [x for x in rows if x["outcome"] not in ("", "assigned")]
    renewed = [x for x in finished if x["outcome"] == "renewed"]
    decided = [x for x in finished if x["outcome"] in ("renewed", "lost")]
    outcomes = Counter(x["outcome"] for x in rows if x["outcome"])
    # Retain the latest labelled example per task. Never infer success from a dismissal.
    samples = Counter(x["history"][0]["strategy"] for x in finished)
    wins = Counter(x["history"][0]["strategy"] for x in renewed)
    def pct(a, b):
        return round(100*a/b, 1) if b else None
    # One main follow-up strategy per open task. Overlapping risk lines stay independent.
    groups = Counter(x["segment"] for x in rows if not x["done"])
    return dict(groups={key: groups[key] for key in SEGMENTS}, count=len(rows), cards=sum(x["cards"] for x in rows),
                high=sum(x["score"] >= 70 and not x["done"] for x in rows),
                opportunities=sum(x["segment"] == "expand" and not x["done"] for x in rows),
                followed=len(touched), completed=len(finished), renewed=len(renewed),
                revenue=sum(x["history"][0]["amount"] for x in renewed),
                contact_pct=pct(len(touched), len(rows)), renewal_pct=pct(len(renewed), len(decided)),
                outcomes=outcomes, strategies=[dict(plan=k, count=v, wins=wins[k]) for k,v in samples.items()],
                early=sum(any(e["outcome"] != "assigned" and e["before_due"] for e in x["history"]) for x in touched),
                expiring=sum(x["due"] is not None or any(e["before_due"] for e in x["history"]) for x in rows))


def dashboard(c, manager="", segment="open", search="", page=1, size=6, focus="", order="priority"):
    rows = [x for x in book(c).values() if not manager or manager == x["manager"]]
    filtered = []
    for x in rows:
        if search and search.casefold() not in " ".join([x["name"], x["manager"], x["industry"], x["account"]]).casefold():
            continue
        if segment == "done":
            if not x["done"]:
                continue
        elif segment != "all":
            if x["done"]:
                continue
            if segment == "assigned" and not x["outcome"]:
                continue
            if segment == "high" and x["score"] < 70:
                continue
            if segment in SEGMENTS and segment != x["segment"]:
                continue
        filtered.append(x)
    filtered.sort(key=lambda x: (-x["seq"] if segment in ("assigned","done") else 0,
                                 x["done"], -x["priority"], -x["fee"], x["task"]))
    # Stable secondary sort: keep the existing priority order on ties.
    if order == "value":
        filtered.sort(key=lambda x: (x["done"], -x["fee"]))
    elif order == "risk":
        filtered.sort(key=lambda x: (x["done"], -x["score"]))
    elif order == "due":
        filtered.sort(key=lambda x: (x["done"], x["due"] is None, x["due"] or 0))
    if focus:
        pos = next((i for i,x in enumerate(filtered) if x["task"] == focus), None)
        if pos is not None:
            page = pos // size + 1
    page = min(page, max(1, (len(filtered)+size-1)//size))
    items = filtered[(page-1)*size:page*size]
    recent = sorted((x for x in rows if x["seq"]), key=lambda x: -x["seq"])[:5]
    return dict(items=[dict(x, history=x["history"][:8]) for x in items],
                version=db.get(c, "data_version"), order=order,
                pending=sum(a["status"] == "pending" and a["severity"] != "medium"
                            and (not manager or a["account_manager"] == manager) for a in db.load(c)["alerts"]),
                resolved=sum(a["status"] == "resolved" and a["severity"] != "medium"
                             and (not manager or a["account_manager"] == manager) for a in db.load(c)["alerts"]),
                total=len(filtered), page=page, summary=summary(rows),
                focus_closed=bool(focus and any(r["task"] == focus and r["done"] for r in rows)),
                demo=db.get(c, "source") == "simulate", ref=db.get(c, "ref"), today=str(date.today()),
                segments=SEGMENTS, outcomes=OUTCOMES, plans=PLANS, scripts=SCRIPTS,
                recent=[dict(name=x["name"], task=x["task"], **{k:x["history"][0][k] for k in
                        ("channel","outcome","created_at","seq","amount")}) for x in recent])


@router.get("")
def list_tasks(manager: str = "", segment: str = "open", search: str = Query("", max_length=100),
               page: int = Query(1, ge=1), size: int = Query(6, ge=1, le=20), focus: str = "",
               order: Literal["priority", "value", "risk", "due"] = "priority"):
    with db.connect() as c:
        return dashboard(c, manager, segment, search.strip(), page, size, focus, order)


@router.get("/revision")
def revision():
    with db.connect() as c:
        return dict(version=db.get(c, "data_version"))


@router.post("/{task}/visit")
def visit(task: str, body: Visit):
    with db.connect(True) as c:
        if db.public_demo.get() and body.channel != "H5":
            raise HTTPException(403, "仅允许 H5 回执")
        row = book(c).get(task)
        if not row or row["seq"] != body.seq or row["done"]:
            raise HTTPException(409, "任务已更新或本批数据已切换，请刷新后查看")
        result = body.outcome
        if result not in OUTCOMES or body.strategy not in PLANS:
            raise HTTPException(422, "请选择跟进方式和结果")
        if result == "assigned" and (body.channel != "PC" or row["seq"]):
            raise HTTPException(409, "任务已派发或不支持重复派单")
        if body.amount and result != "renewed":
            raise HTTPException(422, "仅已续约可登记合同金额")
        if result not in FINAL and result != "assigned":
            if not body.next_date or body.next_date < date.today():
                raise HTTPException(422, "请设置今天或以后的回访日期")
        elif body.next_date:
            raise HTTPException(422, "本次操作不需要回访日期")
        if body.resolve_id:
            expected = {"renewed": PRE, "upgraded": POST}.get(result)
            if not expected or row["risk"] != expected or body.resolve_id != row["alert_id"]:
                raise HTTPException(409, "关联预警已变化或与结果不符，请重新核对")
            c.execute("INSERT OR REPLACE INTO states VALUES (?,?,?)", (body.resolve_id, "resolved", db.now()))
        cur = c.execute("""INSERT INTO visits(batch,task,outcome,strategy,amount,next_date,channel,created_at,
                           score,segment,alert_id,before_due) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (batch(c),task,result,body.strategy,body.amount,str(body.next_date or ""),body.channel,
                         db.now(),row["score"],row["segment"],body.resolve_id,int((row["due"] or 0)>0)))
        db.audit(c, "retention_visit", f"{task} {OUTCOMES[result]} {body.channel}")
        return dict(seq=cur.lastrowid, outcome=result, resolved=bool(body.resolve_id))


@router.get("/samples")
def export_samples(manager: str = ""):
    """Download local labelled rows. No task, customer, account, contact or amount fields."""
    import csv
    import io
    from fastapi.responses import Response
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["来源","业务日","决策时风险分","分群","策略","回执","提前介入","是否误报"])
    with db.connect() as c:
        source = "模拟" if db.get(c, "source") == "simulate" else "导入"
        ref = db.get(c, "ref")
        for customer in book(c).values():
            if (manager and customer["manager"] != manager) or not customer["done"]:
                continue
            event = customer["history"][0]
            writer.writerow([source,ref,event["score"],SEGMENTS[event["segment"]],PLANS[event["strategy"]],
                             OUTCOMES[event["outcome"]],int(any(x["before_due"] and x["outcome"] != "assigned"
                             for x in customer["history"])),int(event["outcome"]=="false_alarm")])
    return Response(output.getvalue().encode("utf-8-sig"), media_type="text/csv",
                    headers={"Content-Disposition":'attachment; filename="retention-feedback.csv"'})


def ask(c, question, manager):
    import re
    if not re.search("流失|挽留|扩容|投诉|工单|下滑|流量下降|回访|迁移意向",question):
        return None
    rows = list(book(c).values())
    if not manager:
        manager = next((x["manager"] for x in rows if re.split(r"[(（]", x["manager"])[0] in question), "")
    industry = next((i for i in sorted({x["industry"] for x in rows}, key=len, reverse=True) if i in question), "")
    rows = [x for x in rows if not x["done"] and (not manager or x["manager"]==manager)
            and (not industry or x["industry"]==industry)]
    labels = [v for v in (manager,industry) if v]
    if "扩容" in question:
        rows = [x for x in rows if x["segment"]=="expand"]
        labels.append("扩容机会")
    if re.search("流失|挽留",question):
        rows = [x for x in rows if x["score"]>=70]
        labels.append("高流失风险")
    if re.search("投诉|工单",question):
        rows = [x for x in rows if any(t["open"] for t in x["tickets"])]
        labels.append("投诉未结")
    if re.search("流量下降|下滑",question):
        rows = [x for x in rows if (x["changes"][1] or 0)<0]
        labels.append("流量下降")
    if "迁移意向" in question:
        rows = [x for x in rows if x["outcome"]=="competitor"]
        labels.append("异网意向")
    if "回访" in question:
        rows = [x for x in rows if x["next_date"]]
        labels.append("待回访")
    match = re.search(r"(?:前|top)\s*(\d+)",question,re.I)
    limit = min(30,max(1,int(match[1]))) if match else 5
    rows.sort(key=lambda x: (x["next_date"] if "回访" in question else "",
                             -x["score"] if "流失" in question else -x["priority"], -x["fee"]))
    fields = ("task","name","manager","score","action","urgency","next_date")
    items = [{k:x[k] for k in fields} for x in rows[:limit]]
    summary = "、".join(labels)+f"共 {len(rows)} 户，涉及 {sum(x['cards'] for x in rows):,} 张卡。"
    if items:
        summary+=f"优先跟进{items[0]['name']}，{items[0]['action']}"
    if db.get(c, "source")=="simulate":
        summary="模拟数据 · "+summary
    return dict(question=question,mode="local_retention",summary=summary,matched_count=len(rows),
                customers=items,items=[],alert_ids=[],filters_applied=dict(labels=labels,limit=limit))



class Dispatch(BaseModel):
    tasks: list[str] = Field(min_length=1, max_length=6)
    version: str


@router.post("/dispatch")
def dispatch(body: Dispatch):
    with db.connect(True) as c:
        if body.version != db.get(c, "data_version") or len(set(body.tasks)) != len(body.tasks):
            raise HTTPException(409, "清单有变化，请刷新后重新确认")
        customers = book(c)
        for task in body.tasks:
            row = customers.get(task)
            if not row or row["seq"]:
                raise HTTPException(409, "客户不存在或已派单，请刷新")
            c.execute('''INSERT INTO visits(batch,task,outcome,strategy,amount,next_date,channel,created_at,
                         score,segment,alert_id,before_due) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',
                      (batch(c),task,"assigned",row["segment"],0,"","PC",db.now(),row["score"],row["segment"],"",0))
        db.audit(c, "retention_dispatch", f"派发 {len(body.tasks)} 户")
    return dict(assigned=len(body.tasks))
