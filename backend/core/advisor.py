import asyncio
import json
import os
import re

import httpx
from dotenv import load_dotenv

from ..db import ROOT
from .risk_engine import GRACE, LABEL, POST, PRE, customer_profiles

load_dotenv(ROOT / ".env")
BASE = os.getenv("LLM_BASE_URL", "https://api.deepseek.com/v1").rstrip("/")
KEY = os.getenv("LLM_API_KEY", "").strip()
MODEL = os.getenv("LLM_MODEL", "deepseek-flash")
FALLBACK = os.getenv("OFFLINE_FALLBACK", "true").lower() not in ("false", "0", "no")


def template(a):
    detail = a["metric_detail"]
    count = a["card_count"]
    if a["risk_type"] == POST:
        reason = f"共享池已用{a['metric_primary']}%，发现{a['anomaly_card_count']}张异常高耗卡"
        tip = (f"预计超套{detail['projected_overage_gb']:.2f}GB，参考费用{detail['est_overage_cost']:.2f}元。"
               "先核实调档生效时间，仅在增量资费低于预计超套费时建议调档。")
        steps = ["核对池内高耗终端的固件更新与重传日志", "出账前向账户管理员确认临时扩容报价", "记录授权和调档回执，下账期复核用量"]
        dept = "政企资费支撑、网络优化"
        action = "核实近期用量变化，比较扩容方案"
    elif a["risk_type"] == PRE:
        reason = f"{count}张到期停用卡最早于{detail['earliest_expire_date']}到期"
        tip = f"涉及年化收入{a['at_risk_revenue']:.2f}元，按关键设备优先核实续费预算。"
        steps = ["按到期日核对设备与停用清单", "确认续费范围并发起审批", "核验有效期顺延后消警并取消后续提醒"]
        dept = "政企续约与账务支撑"
        action = "确认继续使用的设备清单和续费安排"
    else:
        reason = f"{count}张待激活卡将在{detail['target_ym']}结束激活宽限期"
        tip = f"涉及年化收入{a['at_risk_revenue']:.2f}元，先确认投产计划和激活计费政策。"
        steps = ["核对库存批次及开卡日期", "按上线计划安排分批激活", "复核激活状态并对闲置库存申请政策核查"]
        dept = "物联网连接管理支撑"
        action = "核对库存及设备上线日期，安排分批激活"
    return dict(root_cause=reason, financial_tip=tip, action_steps=steps,
                manager_brief=f"【联通督办】{a['customer_name']} / {a['account_id']}，{reason}。请{action}并登记反馈。",
                customer_sms=f"【中国联通政企服务】尊敬的客户，您名下{reason}。请联系专属经理{action}，如已办理请忽略。",
                call_script=f"您好，我是联通政企客户经理。系统显示您名下{reason}。现在方便一起{action}吗？我可以通过约定渠道提供核对清单，待您确认后再办理。",
                synergy_dept=dept)


def unique_fields(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("duplicate JSON field")
    return data


async def advise(a):
    local = template(a)
    result = dict(alert_id=a["alert_id"], mode="offline_fallback", model=MODEL, pii_sanitized=True, advice=local)
    if not KEY:
        return result
    # Never forward user text, identifiers, samples or contact data.
    facts = {k: a[k] for k in ("risk_type", "severity", "card_count", "metric_primary",
                                "anomaly_card_count", "at_risk_revenue")}
    # Let the provider select a reviewed intervention, never author financial facts.
    checks = {
        POST: ["先核实异常高耗终端的重传记录", "先确认池内业务量是否临时增长"],
        PRE: ["优先联系关键设备负责人核实续费范围", "先核对停用影响与审批周期"],
        GRACE: ["先确认库存批次和计划上线日", "优先排查已交付但未激活的终端"],
    }[a["risk_type"]]
    prompt = ("根据风控事实选择最合适的首步核查建议，仅返回JSON对象，字段first_action，"
              "值必须原样选自" + json.dumps(checks, ensure_ascii=False) +
              "。事实：" + json.dumps(facts, ensure_ascii=False))
    try:
        async with asyncio.timeout(20), httpx.AsyncClient(timeout=20, trust_env=False, follow_redirects=False) as client:
            response = await client.post(BASE + "/chat/completions",
                headers={"Authorization": "Bearer " + KEY},
                json=dict(model=MODEL, messages=[dict(role="user", content=prompt)],
                          response_format={"type": "json_object"}, temperature=.15))
            response.raise_for_status()
            data = json.loads(response.json()["choices"][0]["message"]["content"], object_pairs_hook=unique_fields)
            if not isinstance(data, dict):
                return result
            if set(data) == {"first_action"} and data["first_action"] in checks:
                local["action_steps"][0] = data["first_action"]
                local["call_script"] += "建议我们" + data["first_action"] + "。"
            elif data != local:
                # Backwards-compatible full drafts must match every trusted field exactly.
                return result
            result.update(mode="deepseek_online")
    except Exception:
        # Provider, timeout and malformed completions all use the same safe draft.
        pass
    return result


def query(q, snapshot, manager=""):
    text = re.sub(r"[\s,，]", "", q.lower())
    filters = {}
    for pattern, risk in [("宽限|库存|激活", GRACE), ("超套|后付|共享池", POST),
                          ("预付|续费|停用|到期|临期|t-?(?:3|15)", PRE), ("流量(?!沉默)", POST)]:
        if re.search(pattern, text):
            filters["risk_type"] = risk
            break
    managers = sorted(snapshot["stats"], key=len, reverse=True)
    selected = (manager if manager != "all" else "") or next((m for m in managers if re.split(r"[(（]", m)[0].lower() in text), "")
    if selected:
        filters["account_manager"] = selected
    industries = sorted({p["industry"] for p in snapshot["profiles"] if p["industry"]}, key=len, reverse=True)
    industry = next((i for i in industries if i.lower() in text), "")
    if industry:
        filters["industry"] = industry
    if re.search("危急|紧急|t-?3(?![0-9])", text):
        filters["severity"] = "critical"
    elif re.search("t-?15|首次提醒", text):
        filters["severity"] = "high"
    resolved = bool(re.search("已处理|已消警|已解决|已续费", text))
    if resolved:
        filters["status"] = "resolved"
    elif "待处理" in text:
        filters["status"] = "pending"
    alerts = [a for a in snapshot["alerts"] if a["severity"] != "medium"
              and (a["status"] == "resolved") == resolved
              and all(a[k] == v for k, v in filters.items())]
    conditions = [x for x in (selected, industry, LABEL.get(filters.get("risk_type"))) if x]
    silent = "沉默" in text
    if silent:
        rates = {r["customer_id"]: r["silent_ratio_pct"] for r in customer_profiles(snapshot, selected)}
        alerts = [dict(a, silent_ratio_pct=rates.get(a["customer_id"], 0)) for a in alerts]
        threshold = re.search(r"沉默率(?:高于|超过?|大于|>=|≥|至少|>)?(\d+(?:\.\d+)?)%", text)
        if threshold or re.search("高沉默|沉默率(?:偏|较)?高|沉默卡占比高", text):
            pct = float(threshold[1]) if threshold else 60
            strict = threshold and re.search("高于|超过?|大于|>(?!=)", threshold[0])
            alerts = [a for a in alerts if (a["silent_ratio_pct"] > pct if strict else a["silent_ratio_pct"] >= pct)]
            filters["silent_ratio_pct"] = (">" if strict else "≥") + f"{pct:g}%"
            conditions.append("沉默率" + filters["silent_ratio_pct"])
    amount = re.search(r"(?:敞口|收入|损失|金额|费用|价值)(超过?|大于|高于|至少|不低于|>=|≥|>|低于|小于|<=|≤|<|达)?[¥￥]?(\d+(?:\.\d+)?)(万|千|亿)?元?(以上|以下)?", text)
    if amount:
        op, number, unit, suffix = amount.groups()
        value = float(number) * {"万": 10000, "千": 1000, "亿": 100000000, None: 1}[unit]
        sign = ("≤" if suffix == "以下" or op in ("<=", "≤") else "<" if op in ("低于", "小于", "<")
                else ">" if op in ("超", "超过", "大于", "高于", ">") else "≥")
        def matches(v):
            return {">": v > value, "≥": v >= value, "<": v < value, "≤": v <= value}[sign]
        alerts = [a for a in alerts if matches(a["at_risk_revenue"])]
        filters["exposure"] = f"{sign}{value:,.2f}元"
        conditions.append("单笔敞口" + filters["exposure"])
    sort = ("card_count" if re.search("卡数|数量|最多", text) else
            "silent_ratio_pct" if silent and not re.search("敞口最高|按金额", text) else
            "at_risk_revenue" if re.search("收入|损失|金额|费用|价值|敞口", text) else "risk_score")
    match = re.search(r"(?:前|top)(\d+|[一二三四五六七八九十])", text)
    limit = 10
    if match:
        limit = max(1, min(100, int(match[1]) if match[1].isdigit() else "零一二三四五六七八九十".index(match[1])))
    items = sorted(alerts, key=lambda x: (x[sort], x["priority_score"]), reverse=True)[:limit]
    if "severity" in filters:
        conditions.append("紧急" if filters["severity"] == "critical" else "重点")
    scope = "、".join(conditions) or "全部风险线"
    total = sum(a["at_risk_revenue"] for a in alerts)
    status = "已消警" if resolved else "待处理" if filters.get("status") == "pending" else "未消警"
    summary = f"{scope}共{len(alerts)}条{status}预警，涉及{len({a['customer_id'] for a in alerts})}户，合计敞口{total:,.2f}元"
    if items:
        first = items[0]
        summary += f"，前{len(items)}条中首位为{first['customer_name']}（{first['card_count']}张卡，{first['at_risk_revenue']:,.2f}元）"
    return dict(question=q, mode="offline_fallback", summary=summary + "。", filters_applied=dict(**filters, sort_by=sort, limit=limit),
                matched_count=len(alerts), items=items, alert_ids=[a["alert_id"] for a in items])
