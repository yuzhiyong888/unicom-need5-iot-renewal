import re
from .risk_engine import GRACE, LABEL, POST, PRE, customer_profiles
KEY = ''
MODEL = '本地演示'
FALLBACK = True
def template(a):
    detail = a['metric_detail']
    count = a['card_count']
    if a['risk_type'] == POST:
        reason = f"共享池已用{a['metric_primary']}%，发现{a['anomaly_card_count']}张异常高耗卡"
        tip = f"预计超套{detail['projected_overage_gb']:.2f}GB，参考费用{detail['est_overage_cost']:.2f}元。先核实调档生效时间，仅在增量资费低于预计超套费时建议调档。"
        steps = ['核对池内高耗终端的固件更新与重传日志', '出账前向账户管理员确认临时扩容报价', '记录授权和调档回执，下账期复核用量']
        dept = '政企资费支撑、网络优化'
        action = '核实近期用量变化，比较扩容方案'
    elif a['risk_type'] == PRE:
        reason = f"{count}张到期停用卡最早于{detail['earliest_expire_date']}到期"
        tip = f"涉及年化收入{a['at_risk_revenue']:.2f}元，按关键设备优先核实续费预算。"
        steps = ['按到期日核对设备与停用清单', '确认续费范围并发起审批', '核验有效期顺延后消警并取消后续提醒']
        dept = '政企续约与账务支撑'
        action = '确认继续使用的设备清单和续费安排'
    else:
        reason = f"{count}张待激活卡将在{detail['target_ym']}结束激活宽限期"
        tip = f"涉及年化收入{a['at_risk_revenue']:.2f}元，先确认投产计划和激活计费政策。"
        steps = ['核对库存批次及开卡日期', '按上线计划安排分批激活', '复核激活状态并对闲置库存申请政策核查']
        dept = '物联网连接管理支撑'
        action = '核对库存及设备上线日期，安排分批激活'
    return dict(root_cause=reason, financial_tip=tip, action_steps=steps, manager_brief=f"【联通督办】{a['customer_name']} / {a['account_id']}，{reason}。请{action}并登记反馈。", customer_sms=f'【中国联通政企服务】尊敬的客户，您名下{reason}。请联系专属经理{action}，如已办理请忽略。', call_script=f'您好，我是联通政企客户经理。系统显示您名下{reason}。现在方便一起{action}吗？我可以通过约定渠道提供核对清单，待您确认后再办理。', synergy_dept=dept)

def query(q, snapshot, manager=''):
    text = re.sub('[\\s,，]', '', q.lower())
    filters = {}
    for pattern, risk in [('宽限|库存|激活', GRACE), ('超套|后付|共享池', POST), ('预付|续费|停用|到期|临期|t-?(?:3|15)', PRE), ('流量(?!沉默)', POST)]:
        if re.search(pattern, text):
            filters['risk_type'] = risk
            break
    managers = sorted(snapshot['stats'], key=len, reverse=True)
    selected = (manager if manager != 'all' else '') or next((m for m in managers if re.split('[(（]', m)[0].lower() in text), '')
    if selected:
        filters['account_manager'] = selected
    industries = sorted({p['industry'] for p in snapshot['profiles'] if p['industry']}, key=len, reverse=True)
    industry = next((i for i in industries if i.lower() in text), '')
    if industry:
        filters['industry'] = industry
    if re.search('危急|紧急|t-?3(?![0-9])', text):
        filters['severity'] = 'critical'
    elif re.search('t-?15|首次提醒', text):
        filters['severity'] = 'high'
    resolved = bool(re.search('已处理|已消警|已解决|已续费', text))
    if resolved:
        filters['status'] = 'resolved'
    elif '待处理' in text:
        filters['status'] = 'pending'
    alerts = [a for a in snapshot['alerts'] if a['severity'] != 'medium' and (a['status'] == 'resolved') == resolved and all((a[k] == v for k, v in filters.items()))]
    conditions = [x for x in (selected, industry, LABEL.get(filters.get('risk_type'))) if x]
    silent = '沉默' in text
    if silent:
        rates = {r['customer_id']: r['silent_ratio_pct'] for r in customer_profiles(snapshot, selected)}
        alerts = [dict(a, silent_ratio_pct=rates.get(a['customer_id'], 0)) for a in alerts]
        threshold = re.search('沉默率(?:高于|超过?|大于|>=|≥|至少|>)?(\\d+(?:\\.\\d+)?)%', text)
        if threshold or re.search('高沉默|沉默率(?:偏|较)?高|沉默卡占比高', text):
            pct = float(threshold[1]) if threshold else 60
            strict = threshold and re.search('高于|超过?|大于|>(?!=)', threshold[0])
            alerts = [a for a in alerts if (a['silent_ratio_pct'] > pct if strict else a['silent_ratio_pct'] >= pct)]
            filters['silent_ratio_pct'] = ('>' if strict else '≥') + f'{pct:g}%'
            conditions.append('沉默率' + filters['silent_ratio_pct'])
    amount = re.search('(?:敞口|收入|损失|金额|费用|价值)(超过?|大于|高于|至少|不低于|>=|≥|>|低于|小于|<=|≤|<|达)?[¥￥]?(\\d+(?:\\.\\d+)?)(万|千|亿)?元?(以上|以下)?', text)
    if amount:
        op, number, unit, suffix = amount.groups()
        value = float(number) * {'万': 10000, '千': 1000, '亿': 100000000, None: 1}[unit]
        sign = '≤' if suffix == '以下' or op in ('<=', '≤') else '<' if op in ('低于', '小于', '<') else '>' if op in ('超', '超过', '大于', '高于', '>') else '≥'

        def matches(v):
            return {'>': v > value, '≥': v >= value, '<': v < value, '≤': v <= value}[sign]
        alerts = [a for a in alerts if matches(a['at_risk_revenue'])]
        filters['exposure'] = f'{sign}{value:,.2f}元'
        conditions.append('单笔敞口' + filters['exposure'])
    sort = 'card_count' if re.search('卡数|数量|最多', text) else 'silent_ratio_pct' if silent and (not re.search('敞口最高|按金额', text)) else 'at_risk_revenue' if re.search('收入|损失|金额|费用|价值|敞口', text) else 'risk_score'
    match = re.search('(?:前|top)(\\d+|[一二三四五六七八九十])', text)
    limit = 10
    if match:
        limit = max(1, min(100, int(match[1]) if match[1].isdigit() else '零一二三四五六七八九十'.index(match[1])))
    items = sorted(alerts, key=lambda x: (x[sort], x['priority_score']), reverse=True)[:limit]
    if 'severity' in filters:
        conditions.append('紧急' if filters['severity'] == 'critical' else '重点')
    scope = '、'.join(conditions) or '全部风险线'
    total = sum((a['at_risk_revenue'] for a in alerts))
    status = '已消警' if resolved else '待处理' if filters.get('status') == 'pending' else '未消警'
    summary = f"{scope}共{len(alerts)}条{status}预警，涉及{len({a['customer_id'] for a in alerts})}户，合计敞口{total:,.2f}元"
    if items:
        first = items[0]
        summary += f"，前{len(items)}条中首位为{first['customer_name']}（{first['card_count']}张卡，{first['at_risk_revenue']:,.2f}元）"
    return dict(question=q, mode='offline_fallback', summary=summary + '。', filters_applied=dict(**filters, sort_by=sort, limit=limit), matched_count=len(alerts), items=items, alert_ids=[a['alert_id'] for a in items])
