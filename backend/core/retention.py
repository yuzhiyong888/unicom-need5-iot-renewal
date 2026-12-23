"""Customer-level decisions. Only simulator batches receive synthetic history."""
from collections import defaultdict
from datetime import date, timedelta
from hashlib import sha256

from .. import db
from .risk_engine import GRACE, POST, PRE

OUTCOMES = {
    "assigned": "已派单", "promised": "承诺续约", "later": "暂缓决策",
    "competitor": "异网迁移意向", "complaint": "投诉待解决",
    "renewed": "已续约", "upgraded": "已调档", "lost": "拒绝续约", "false_alarm": "误报",
}
FINAL = {"renewed", "upgraded", "lost", "false_alarm"}
PLANS = {"repair": "优先修复服务", "retain": "走访核实用量", "renew": "逐批核对续费",
         "expand": "评估扩容方案", "activate": "核实投产计划", "review": "例行回访"}
SCRIPTS = {
    "repair": "我们想先把上次反馈的问题解决好。现在还有哪些终端受到影响？我来协调技术人员，并和您约定回访时间。",
    "retain": "最近设备使用有些变化，想确认是季节性停产、设备调整，还是网络体验有变化？我们可以一起核对受影响的站点。",
    "renew": "想和您核对一下近期的到期停用清单，哪些设备需要持续在线？我们可以先核实关键设备的续费安排。",
    "expand": "最近共享池用量接近或超过套餐额度，您近期有新增终端吗？我可以把维持现状和扩容的费用列出来供您比较。",
    "activate": "想了解一下库存卡的投产节奏，我们可以按项目进度一起核对激活批次和日期。",
    "review": "想了解一下设备近期的使用情况，以及下个周期的连接和服务需求，方便约个时间核对吗？",
}
SEGMENTS = {"repair": "服务修复", "retain": "流失挽留", "renew": "续约窗口",
            "expand": "扩容机会", "activate": "库存激活", "review": "常规观察"}


def simulated_series(seed, active, usage, fee, ref):
    # Endpoints match the simulated card snapshot. Prior points are scenarios, not observations.
    pattern = seed % 10
    if pattern < 3:
        changes = (-23 - seed % 19, -37 - seed % 29, -17 - seed % 18)
    elif pattern < 6:
        changes = (12 + seed % 13, 31 + seed % 29, 8 + seed % 10)
    else:
        changes = (seed % 13 - 6, seed % 21 - 10, seed % 9 - 4)
    series = []
    for idx, (end, delta) in enumerate(zip((active, usage, fee), changes)):
        start = end / (1 + delta / 100)
        values = [start * (1 + (((seed >> (i + idx)) % 9) - 4) / 100) for i in (1, 2)]
        values.extend(start + (end - start) * f for f in (0, .28, .72, 1))
        series.append([round(x) if idx == 0 else round(x, 2) for x in values])
    complaints = 2 + seed % 3 if pattern == 0 else int(pattern in (1, 6))
    unresolved = int(pattern in (0, 1, 6)) + int(pattern == 0)
    tickets = [dict(day=str(ref - timedelta(days=3 + 12*i)),
                    subject=["终端频繁离线", "区域信号弱", "用量核对", "设备接入咨询"][i],
                    open=i < unresolved) for i in range(complaints)]
    return series, tickets


def delta(values):
    return round((values[-1] / values[-4] - 1) * 100, 1) if values and values[-4] else None


def portrait(group, alerts, demo, ref):
    p = group[0]
    usage = sum(x.get("usage_mb", 0) for x in group) / 1024
    active = sum(x["active_cards"] for x in group)
    fee = round(sum(x.get("monthly_fee", 0) for x in group), 2)
    seed = int(sha256(p["customer_id"].encode()).hexdigest()[:8], 16)
    series, tickets = simulated_series(seed, active, usage, fee, ref) if demo else ([], [])
    changes = [delta(v) for v in series] if demo else [None] * 3
    lines = {a["risk_type"] for a in alerts}
    known = sum(x.get("known_active", x["active_cards"]) for x in group)
    silent = round(100 * sum(x["zero_active"] for x in group) / known, 1) if known else None
    evidence = []
    assumptions = []
    for label, value, weight in zip(("活跃连接", "流量", "账单"), changes, (0.60, 0.42, 0.52)):
        if value is not None and value <= -10:
            assumptions.append((len(evidence), f"{label}降幅回到 10% 以内"))
            evidence.append((f"{label}下降 {abs(value):g}%", min(25, round(-value * weight))))
    opened = sum(x["open"] for x in tickets)
    if tickets:
        evidence.append((f"90 天内 {len(tickets)} 次投诉", min(10, len(tickets)*5)))
    if opened:
        assumptions.append((len(evidence), "全部未结工单已确认修复"))
        evidence.append((f"{opened} 件工单未结", min(15, opened*10)))
    if silent and silent >= 60:
        assumptions.append((len(evidence), "沉默率降至 60% 以下"))
        evidence.append((f"沉默率 {silent:g}%", 15))
    due = min((a["metric_primary"] for a in alerts if a["risk_type"] == PRE), default=None)
    if due is not None:
        assumptions.append((len(evidence), "临期停用清单已全部处理"))
        evidence.append((f"到期停用剩 {due} 天", 15 if due <= 3 else 10))
    score = min(100, sum(points for _, points in evidence))
    if opened:
        segment = "repair"
    elif score >= 40 or (silent or 0) >= 60:
        segment = "retain"
    elif POST in lines and (changes[1] or 0) >= 15:
        segment = "expand"
    elif PRE in lines:
        segment = "renew"
    elif GRACE in lines:
        segment = "activate"
    elif POST in lines:
        segment = "review"
    else:
        segment = "review"
    target_line = {"expand": POST, "renew": PRE, "activate": GRACE}.get(segment, PRE)
    target = max(alerts, key=lambda a: (a["risk_type"] == target_line, a["priority_score"]), default={})
    exposure = round(sum(a["at_risk_revenue"] for a in alerts), 2)
    # Priority accounts for urgency and business value separately from churn signals.
    priority = score + min(15, fee / 500) + (16 if due is not None and due <= 3 else 0) + (5 if alerts else 0)
    action = {
        "repair": "先约技术人员排障，回访确认恢复后再谈续约。",
        "retain": "核实停产、设备迁移和网络体验，先查原因再谈价格。",
        "expand": "核实新增终端与异常跑流，比较调档和超套成本。",
        "renew": "先核对关键设备的到期清单，再确认续费预算和审批人。",
        "activate": "按项目投产节点确认激活批次，避免库存卡错过宽限期。",
        "review": "核实共享池内高耗终端和设备重传，先确认用量变化原因。" if POST in lines else "保持例行回访，确认下季度设备计划和服务需求。",
    }[segment]
    industry = {
        "冷链物流": "运输途中温度回传有中断吗？",
        "安防监控": "哪些点位需要全天在线？",
        "工业网关": "最近有产线检修或网关换型吗？",
        "智慧表计": "最近采集频次或抄表周期有调整吗？",
        "共享设备": "近期投放点位和设备规模有变化吗？",
        "车联网": "最近有车辆停驶或终端更换吗？",
    }.get(p["industry"], "近期设备投产计划有调整吗？")
    return dict(assumptions=assumptions, discovery=industry, name=p["customer_name"], manager=p["account_manager"], industry=p["industry"],
                cards=sum(x["total_cards"] for x in group), active=active, silent=silent,
                series=series, changes=changes, tickets=tickets, fee=fee, usage=round(usage, 2),
                pool_cost=target.get("metric_detail", {}).get("est_overage_cost", 0),
                exposure=exposure, score=score, factors=evidence, segment=segment,
                priority=round(priority, 2), action=action, due=due,
                urgency="今日联系" if opened or score >= 70 or (due is not None and due <= 3)
                else "48 小时内" if segment != "review" else "本月回访",
                alert_id=target.get("alert_id"), stage=target.get("stage_tag"), risk=target.get("risk_type"),
                customer_id=p["customer_id"], alert_count=len(alerts), account=target.get("account_id", p["account_id"]))


def batch(c):
    return db.get(c, "batch") or db.get(c, "version")


def book(c):
    def build():
        snap = db.load(c)
        ref = date.fromisoformat(snap["ref_date"])
        demo = db.get(c, "source") == "simulate"
        current = batch(c)
        groups, risks, visits = defaultdict(list), defaultdict(list), defaultdict(list)
        for p in snap["profiles"]:
            groups[p["customer_id"], p["account_manager"]].append({**p, **snap["account_summary"][p["account_id"]]})
        for a in snap["alerts"]:
            if a["severity"] != "medium" and a["status"] != "resolved":
                risks[a["customer_id"], a["account_manager"]].append(a)
        for row in c.execute("SELECT * FROM visits WHERE batch=? ORDER BY seq DESC", (current,)):
            visits[row["task"]].append(dict(row))
        customers = {}
        for key, group in groups.items():
            task = sha256(repr((current, key)).encode()).hexdigest()[:24]
            info = portrait(group, risks[key], demo, ref)
            log = visits[task]
            last = log[0] if log else {}
            outcome = last.get("outcome", "")
            customers[task] = dict(info, task=task, seq=last.get("seq", 0), outcome=outcome,
                                   done=outcome in FINAL, history=log, next_date=last.get("next_date", ""))
        return customers
    return db.cached(c, "retention-book", build)
