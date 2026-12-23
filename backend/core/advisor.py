import asyncio
import json
import os
import re

import httpx
from dotenv import load_dotenv

from ..db import ROOT
from .risk_engine import GRACE, LABEL, POST, PRE

load_dotenv(ROOT / ".env")
BASE = os.getenv("LLM_BASE_URL", "https://api.deepseek.com/v1").rstrip("/")
KEY = os.getenv("LLM_API_KEY", "").strip()
MODEL = os.getenv("LLM_MODEL", "deepseek-chat")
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


async def advise(a):
    local = template(a)
    result = dict(alert_id=a["alert_id"], mode="offline_fallback", model=MODEL, pii_sanitized=True, advice=local)
    if not KEY:
        return result
    # Never forward user text, identifiers, samples or contact data.
    facts = {k: a[k] for k in ("risk_type", "severity", "stage_tag", "industry", "card_count", "metric_primary",
                               "metric_detail", "anomaly_card_count", "at_risk_revenue", "reason_tags") if k in a}
    prompt = ("你是中国联通物联网政企客户经营顾问。仅根据以下脱敏风控事实生成简洁专业的中文JSON，禁止虚构未给出的金额、资费、折扣或承诺。"
              "必须返回严格JSON对象，其中 action_steps 为3条可执行中文短句数组，其余字段为非空字符串。字段名必须严格为："
              + ",".join(local) + "。脱敏事实：" + json.dumps(facts, ensure_ascii=False))
    try:
        async with asyncio.timeout(20), httpx.AsyncClient(timeout=20) as client:
            response = await client.post(BASE + "/chat/completions",
                headers={"Authorization": "Bearer " + KEY},
                json=dict(model=MODEL, messages=[dict(role="user", content=prompt)],
                          response_format={"type": "json_object"}, temperature=.15))
            response.raise_for_status()
            data = json.loads(response.json()["choices"][0]["message"]["content"])
            for key in local:
                values = data[key] if key == "action_steps" else [data[key]]
                if not isinstance(values, list) or len(values) != (3 if key == "action_steps" else 1):
                    return result
                if any(not isinstance(v, str) or not v.strip() for v in values):
                    return result
            result.update(mode="deepseek_online", advice={k: data[k] for k in local})
    except Exception:
        # Provider, timeout and malformed completions all use the same safe draft.
        pass
    return result


def query(q, snapshot):
    alerts = [a for a in snapshot["alerts"] if a["severity"] != "medium"]
    filters = {}
    for pattern, risk in [("宽限|库存|激活", GRACE), ("超套|后付|流量|共享池", POST), ("预付|续费|停用|到期", PRE)]:
        if re.search(pattern, q):
            filters["risk_type"] = risk
            break
    for name in snapshot["stats"]:
        if name in q or name.split("(")[0] in q:
            filters["account_manager"] = name
            break
    if re.search("危急|紧急", q):
        filters["severity"] = "critical"
    if re.search("已处理|已消警|已解决", q):
        filters["status"] = "resolved"
    else:
        alerts = [a for a in alerts if a["status"] != "resolved"]
    for key, value in filters.items():
        alerts = [a for a in alerts if a[key] == value]
    sort = ("card_count" if re.search("最多|卡数|数量", q) else
            "at_risk_revenue" if re.search("收入|损失|金额|费用|价值", q) else "risk_score")
    match = re.search(r"(?:前|top)\s*(\d+)", q, re.I)
    limit = min(100, int(match[1])) if match else 10
    items = sorted(alerts, key=lambda x: x[sort], reverse=True)[:limit]
    summary = f"匹配{len(alerts)}条{LABEL.get(filters.get('risk_type'), '')}预警，显示前{len(items)}条。"
    if items:
        first = items[0]
        summary += f"首位为{first['customer_name']}（{first['account_id']}），涉及{first['card_count']}张卡，风险金额{first['at_risk_revenue']:.2f}元。"
    return dict(question=q, mode="offline_fallback", summary=summary, filters_applied=dict(**filters, sort_by=sort, limit=limit),
                matched_count=len(alerts), items=items, alert_ids=[a["alert_id"] for a in items])

