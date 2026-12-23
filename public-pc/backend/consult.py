"""Business Q&A. Resolve scope and numbers locally, independent of model availability."""
import re
import unicodedata
from datetime import date

from . import db, retention_api
from .core import advisor
from .core.retention import OUTCOMES, SCRIPTS, book
from .core.risk_engine import POST, PRE, GRACE

START = ["今天先联系谁？", "给我一份晨会简报", "共享池怎么预警？"]
NEXT = ["风险分怎么算的？", "帮我写条微信", "这户有回执吗？"]
HELP = "可以问具体客户、续约规则、今日待办或回执。比如输入客户编号和「为什么要先联系」，也可以让我写一段回访短信。"
FIELDS = ("task", "name", "manager", "score", "action", "urgency", "next_date")
SCENES = {
    "unreachable": ("换个时间再打，先发一条简短消息，约好下次沟通。还没确认续约时保留预警。",
                    "刚才没能联系上您。想和您核对一下物联网卡的使用情况，您看今天下午还是明天上午方便？"),
    "price": ("先问清客户想控制月费，还是担心超套。给出报价前，把同一账期的费用列清楚。",
              "您是觉得固定月费高，还是最近多出的费用比较多？我把这两项分开核对，再和您一起看哪种方案合适。"),
    "rival": ("确认对方看重覆盖、费用还是服务。先了解迁移范围和决策时间，不承诺未经审批的折扣。",
              "您考虑换网，主要是哪些地方用起来不方便？方便的话，咱们先挑一个影响最大的点位，一起看看情况。"),
    "later": ("约好下一次联系时间，登记「暂缓决策」。到期前再确认关键设备，未确认续费前保留提醒。",
              "可以，您看哪天方便再聊？我先把需要确认的设备列出来，咱们下次只核对这几项。"),
    "service": ("先问清故障地点、开始时间和影响范围，约定反馈时间，再核对有没有临期设备。",
                "这次离线集中在哪些点位？大概从什么时候开始的？我先协调技术同事排查，咱们约个时间同步进展。"),
}


def reply(text, topic, rows=(), *, evidence=(), follow=None, total=None, focus=None, draft=""):
    cards = [{key: row[key] for key in FIELDS} for row in rows]
    return dict(summary=text, topic=topic, mode="local_consult", items=[], alert_ids=[],
                filters_applied={}, customers=cards, matched_count=len(cards) if total is None else total,
                evidence=list(evidence), suggestions=follow if follow is not None else (NEXT if focus else START),
                context_task=focus["task"] if focus else "", draft=draft)


def guide(q, rules):
    """Only answer workflow and policy questions here. Numeric lists use the original query."""
    if re.search("你是谁|^你能|能问什么|怎么用通通|你会什么|你好$|^帮助$", q):
        return reply(HELP, "使用帮助")
    if re.search("数据.*(哪里来|来源|从哪|真实|模拟)|模拟数据.*(意思|含义)|有真实数据吗|数据是真的吗",q):
        return reply("页面按业务日展示数据。标有「模拟数据」的批次用样例卡表、账单和工单演示。导入的卡表只计算能核实的指标，缺失的历史记录不作推断。","数据来源")
    if re.search("p[012]|优先级|跟进分|跟进顺序",q) and re.search("什么意思|怎么分|怎么算|如何.*计算|区别|怎么排|怎么定|标准",q):
        return reply("未办结的客户中，跟进分达到 115 分或 3 天内将停用的列为 P0。其余客户中，跟进分达到 70 分或有未结预警的列为 P1，其他列为 P2。",
                     "跟进顺序",evidence=["跟进分会参考流失风险、月费、距停用天数和未结预警。已办结的客户单独列出。"],follow=["今天先联系谁？","哪些是 P0 客户？"])
    if re.search("介绍(一下)?(这个)?(系统|平台|网站|项目|产品)|向领导介绍|(系统|网站|项目|平台|产品).*(干什么|功能|做什么|用处|解决什么|怎么用|作用|特色|亮点|有什么用|是干嘛)",q):
        return reply("这个工作台帮客户经理决定今天该先找谁、为什么要联系、电话里先问什么。选一户就能一起看用量、到期日和工单。派单后，经理用手机登记结果，电脑同步续约金额和预警状态。","工作台介绍",follow=["今天先联系谁？","三类预警有什么区别？","怎么演示？"])
    if re.search("怎么演示|怎么路演|演示流程|如何演示|演示一下|怎么给.*演示",q):
        return reply("在经营总览选一户，先看预警原因和跟进建议，再点「派给经理」。手机扫码提交回执后，回到电脑看续约金额和消警状态。只想了解流程，可以点「60 秒演示」，不会改动清单。", "使用帮助")
    if re.search("为什么.*(没同步|没消警|没收到)|手机.*(没同步|不同步)|回执.*(找不到|看不到|不同步)|码.*(扫不开|打不开)",q):
        return reply("先核对二维码对应的工作台、经理和客户编号。公开演示和本机各用一份数据。再到「跟进结果」查回执，看看提交时有没有勾选消警。","同步排查",
                     evidence=["用本机转发地址时，电脑、UUMit 和对应服务都要保持在线。","到期、超套和激活宽限分开处理，消除一条预警不会关闭其他提醒。"])
    if re.search("怎么|如何|哪[个里]|流程|步骤|收不到|不同步|没同步|打不开|没收到|操作|找不到|看不到|什么区别|能否", q):
        if re.search("查找|搜索|筛选|排序|选客户|找客户|按经理|找一户|切换经理",q):
            return reply("电脑右上角切换客户经理，在「今日跟进」点放大镜搜索编号或客户名。清单可以按流失风险、月费或最早停用时间排序。手机端在「客户跟进」筛选待办和回访。","操作说明")
        if re.search("导入|上传|缺.*列|表格|模板|jasper|清洗",q):
            return reply("在本机管理端打开设置，导入卡表并核对字段映射。再按账户 ID 关联经理和行业，查看有效卡数、缺失列和修复记录。公开体验版只用模拟数据，不接收业务文件。", "数据导入")
        if re.search("派单|手机|扫码|二维码|h5|回执|同步|登记|消警|销警|处理完", q):
            return reply("在电脑选中客户，点「派给经理」并确认。用手机扫这户的二维码，选跟进结果。已续约时填合同金额，需要消警就勾选对应预警，再提交。", "派单与回执",
                         evidence=["手机和电脑要进入同一版本，选择同一位经理。核对客户编号，在「跟进结果」查看最近回执。",
                                   "登记续约和消警是两件事。未勾选消警时提醒仍保留，其他风险线独立处理。"],
                         follow=["这户有回执吗？", "已续约多少户？", "预付费怎么提醒？"])
    if re.search("会怎样|会发生|含义|什么|为什么|为何|怎么|如何|啥|区别|口径|解释|介绍|规则|机制|几号|哪天|何时|多久|提前几|是否|会不会|提醒吗|算不算|标准|多少触发|阈值|会.*吗|对吗",q):
        if re.search("三大规则|三条规则|三类|三种|三线|有哪些规则|预警规则|都有哪些预警|宽限.*预付|预付.*宽限",q) and "敞口" not in q:
            return reply(f"分三类处理。共享池看账户总用量，达到 {rules.postpaid_threshold_pct:g}% 预警。预付费只提醒到期停用卡，跳过自动续约。激活宽限按自然月单独计算。", "预警规则",
                         follow=["共享池怎么预警？","预付费怎么提醒？","宽限期怎么算？"])
        if re.search("宽限|库存卡|发卡|激活",q):
            return reply(f"激活宽限期提前 {rules.grace_advance_months} 个自然月提醒。优先用宽限到期日，缺失时按发卡日加 {rules.grace_default_days} 天推算。"
                         + ("例如 8 月到期，7 月就提醒。" if rules.grace_advance_months==1 else "")
                         + "它与预付费到期分开计算，处理一条不会消除另一条。","激活宽限期",follow=["下月宽限期到期卡数前5户","预付费怎么提醒？"])
        if re.search("预付|自动续|到期停用|t-?(3|15)",q) and not re.search("续费.*联系|到期.*开口",q):
            return reply(f"只提醒到期停用卡。先在到期前 {rules.prepaid_first_days} 天提醒，再在前 {rules.prepaid_second_days} 天提醒。自动续约卡跳过，确认处理并消警后不再提醒这笔到期。", "预付费到期",follow=["T-3 预付费前5户","怎么消警？"])
        if re.search("后付|共享池|超套|出账|单卡|核算|95%",q) and not re.search("报价|划算|比价|怎么办",q):
            return reply(f"每月 {rules.run_day} 日集中核算，{rules.billing_day} 日 00:00 出账。后付费看整个账户的共享池，用量达到 {rules.postpaid_threshold_pct:g}% 才触发预警。单卡高耗只作核查线索，不能代替总池阈值。", "后付费共享池",follow=["超套费用最高的前5户","三类预警有什么区别？"])
        if re.search("风险敞口|敞口|挽回金额|续约率|跟进覆盖|沉默率",q) and not re.search("这户|这家|这个客户|该户|他|她|它|多少",q):
            if "沉默率" in q:
                return reply("沉默率是有用量记录的活跃卡里，流量为零的卡所占的比例。没有用量记录时，先核对数据是否齐全。","指标说明")
            if "续约率" in q or "跟进覆盖" in q:
                return reply("续约率按已续约户数除以已续约与拒绝续约的总户数计算。跟进覆盖按有跟进结果的客户占全部客户的比例计算，只派单不算已跟进。","指标说明")
            return reply("风险敞口包括预计超套费和到期、激活宽限相关的年化金额。它用于安排跟进顺序。合同金额按经理登记的续约回执汇总，不能把风险敞口算成已挽回收入。","金额口径")
        if re.search("六维|六个维度|雷达图|画像.*指标|客户画像.*(意思|看|解读|有什么|包括)|画像怎么",q):
            return reply("六个维度看月费、活跃连接、流量、服务记录、距停用天数和客户关系。点雷达图上的维度能看计算依据。续约紧迫越高越急，缺少可比记录时显示「—」。", "客户画像",follow=NEXT)
    return None


def reference(q, rows):
    # ID references must be distinct from amounts, thresholds, dates and Top N.
    codes = []
    for match in re.finditer(r"(?<![\d.])(\d{1,6})(?![\d.])",q):
        code=match[1]
        before=q[:match.start()]
        after=q[match.end():]
        if re.match(r"元|万|%|天|户|张|个|年|月|日|号出账|分|件|家|倍|gb|mb|块|千|秒",after):
            continue
        if re.search(r"(?:top|前|t-?|报价|金额|费用|高于|超|超过|低于|至少|[¥￥>≥<≤])$",before):
            continue
        if len(code)>=3 or re.search(r"(?:编号|客户|企业|cust_|账户|acc_)[为是·_#]?$",before) or re.match("这户|这家|号客户",after):
            codes.append(code.lstrip("0") or "0")
    if not codes:
        return [],False
    picked=[]
    for code in dict.fromkeys(codes):
        candidates=[]
        for x in rows:
            for field in ("customer_id","name"):
                key=re.search(r"(?:^|[_·\s])(\d+)$",x[field])
                if key and (key[1].lstrip("0") or "0")==code:
                    candidates.append(x)
                    break
        if len(candidates)!=1:
            return [],True
        picked.append(candidates[0])
    return picked,False


def display(row):
    return re.sub(r"_(\d+)$",r" · \1",row["name"])


def describe(row):
    points=sorted(row["factors"],key=lambda pair:-pair[1])
    return "，".join(f"{label}（+{weight}）" for label,weight in points) or "没有触发当前评分项"


def grade(row):
    return "已办结" if row["done"] else "P0" if row["priority"]>=115 or (row["due"] is not None and row["due"]<=3) else "P1" if row["priority"]>=70 or row["alert_count"] else "P2"


def status(row):
    if not row["history"]:
        return "还没有派单或回执记录。"
    event=row["history"][0]
    if event["outcome"]=="assigned":
        return "已派给"+row["manager"]+"，还没有收到跟进结果。"
    result=f"{event['channel']} 登记{OUTCOMES[event['outcome']]}"
    if event["outcome"]=="renewed":
        result+=f"，合同金额 {event['amount']:,} 元"
    result+= "，本次已消警" if event["alert_id"] else "，本次未勾选消警"
    if row["next_date"]:
        result+="，下次回访 "+row["next_date"]
    return result+"。"


def customer_answer(q,row,demo,topic,alerts):
    name=display(row)
    open_tickets=[t for t in row["tickets"] if t["open"]]
    signals=[]
    if row["due"] is not None and topic in {"profile","meeting","call","sms","needs"}:
        signals.append(f"部分预付费卡距停用还有 {row['due']} 天，先核对不能停机的设备。")
    def answer(message,kind,extra=(),follow=NEXT,draft=""):
        return reply(message,kind,[row],evidence=[*signals,*extra],focus=row,follow=follow,draft=draft)
    if topic=="needs":
        priorities={"工业网关":"生产线持续回传数据","冷链物流":"温度记录完整","车联网":"车辆定位不中断","安防监控":"关键点位在线","智慧表计":"按期抄表","共享设备":"交易高峰时设备稳定"}
        need=priorities.get(row["industry"],"设备能正常联网")
        notes=["未结工单："+t["subject"] for t in open_tickets]
        return answer(f"这户可能更关心{need}。"+("先确认故障是否恢复，再谈费用。" if notes else "先确认设备计划和预算，再决定是否调整套餐。"),
                      "待核实的需求",notes+["这是根据行业和现有记录推测的，尚未得到客户确认。",row["discovery"]])
    if topic=="figures":
        silent="暂无可比用量" if row["silent"] is None else f"零流量卡占比 {row['silent']:g}%"
        return answer(f"{name}，由{row['manager']}负责，共 {row['cards']:,} 张卡，活跃 {row['active']:,} 张，{silent}。","客户档案",
                      [f"当期用量 {row['usage']:,.2f} GB，月费 {row['fee']:,.2f} 元，未消警风险敞口 {row['exposure']:,.2f} 元。"])
    if topic=="deadline":
        due=[]
        for a in alerts:
            if a["severity"]=="medium" or a["status"]=="resolved":
                continue
            if a["risk_type"]==PRE:
                due.append(f"到期停用 {a['card_count']:,} 张，最早 {a['metric_detail']['earliest_expire_date']} 到期。")
            if a["risk_type"]==GRACE:
                due.append(f"激活宽限 {a['card_count']:,} 张，截止月份 {a['metric_detail']['target_ym']}。")
        return answer("当前有以下到期提醒。" if due else "当前没有待处理的到期提醒。系统只显示提醒窗口内的记录。","到期清单",due[:8])
    if topic=="receipt":
        return answer(status(row)+f"目前有 {row['alert_count']} 条预警未消除。","跟进记录",
                      [f"{e['created_at']} · {e['channel']} · {OUTCOMES[e['outcome']]}" for e in row["history"][:3]],
                      ["怎么提交回执？","这户还要跟进什么？"])
    if topic=="estimate":
        close_service=bool(re.search("工单|故障|投诉|排障|掉线",q))
        close_due=bool(re.search("消警|续费|续约|停用|到期",q)) or not close_service
        removed=[i for i,label in row["assumptions"] if (close_service and "工单" in label) or (close_due and "停用" in label)]
        score=min(100,sum(v for i,(_,v) in enumerate(row["factors"]) if i not in removed))
        terms="、".join(row["factors"][i][0] for i in removed)
        message=(f"假设「{terms}」对应的风险项全部解除，风险分从 {row['score']} 分变为 {score} 分。"
                 if terms else "当前没有对应的加分项，不能据此估算降分。")
        return answer(message,"风险试算",["只做试算，未更改预警、工单或续约记录。",describe(row)],["这户还有哪些工单？","怎么提交回执？"])
    if topic=="trend":
        if not row["series"]:
            return answer("目前只有本期卡表，没有可比较的月度历史。可以先核对本期活跃卡和流量。","用量变化",[f"活跃 {row['active']:,} 张，用量 {row['usage']:,.2f} GB。"])
        lines=[]
        offset=-2 if re.search("上月|上个月|环比",q) else -4
        for label,unit,values,pct in zip(("活跃连接","流量","月费"),("张","GB","元"),row["series"],row["changes"]):
            if offset==-2:
                pct=round((values[-1]/values[-2]-1)*100,1) if values[-2] else None
            change="缺少基数" if pct is None else f"{pct:+g}%"
            lines.append(f"{label}　{values[offset]:,g} → {values[-1]:,g} {unit}（{change}）")
        return answer(("和上个月相比，" if offset==-2 else "和三个月前相比，")+ "，".join(lines)+"。","经营趋势",["用量变化的原因还要和客户确认。"+row["discovery"]],["为什么先联系这户？","电话怎么开场？"])
    if topic=="ticket":
        if not demo:
            return answer("当前卡表没有接入历史工单，无法确认投诉件数和处理进度。","服务记录")
        return answer(f"近 90 天有 {len(row['tickets'])} 件工单，{len(open_tickets)} 件未结。"+("先确认受影响的点位和恢复时间。" if open_tickets else ""),
                      "服务记录",[f"{t['day']} · {t['subject']} · "+("处理中" if t["open"] else "已结") for t in row["tickets"]],["工单都解决后还有多少分？","客户说总掉线，怎么回？"])
    if topic=="cost":
        pools=[a for a in alerts if a["risk_type"]==POST and a["status"]!="resolved" and a["severity"]!="medium"]
        cost=sum(a["metric_detail"]["est_overage_cost"] for a in pools)
        offer=re.search(r"(?:报价|调档|扩容|多花|加收|加价|每月|多付|增加|多交|加)(?:是|为|费|要)?[¥￥]?(\d{1,8}(?:\.\d{1,2})?)元?",q)
        if not pools:
            return answer("这户没有待处理的共享池超套预警，缺少可比较的预计超套费。","费用对比")
        if not offer:
            return answer(f"当前 {len(pools)} 个共享池预计超套费合计 {cost:,.2f} 元。请先确认扩容增量费用和生效账期。","费用对比",follow=["假设扩容报价 120 元，划算吗？","电话怎么开场？"])
        delta=round(cost-float(offer[1]),2)
        return answer(f"按同一账期、覆盖全部相关池且扩容后不再超套估算，扩容比预计超套费"+(f"少 {delta:,.2f} 元。" if delta>0 else f"多 {-delta:,.2f} 元。" if delta<0 else "相同。"),
                      "费用对比",[f"预计超套费 {cost:,.2f} 元，假设增量报价 {float(offer[1]):,.2f} 元。生效前需核实资费。"])
    if topic in SCENES or topic in ("sms","call","short","meeting"):
        return communication(q,row,topic,answer,open_tickets)
    if topic=="score":
        return answer(f"这户的流失风险是 {row['score']} 分。{describe(row)}。","评分明细",
                      ["各项相加，最高 100 分。70 分起列为高风险，分数不代表流失概率。",
                       f"跟进分 {row['priority']:g}，在流失分之外还考虑月费、停用时间和未结预警。当前优先级 {grade(row)}。"],
                      ["假设消警后还剩多少分？","近三个月有什么变化？","电话怎么开场？"])
    if topic=="profile":
        action=row["action"]
        if row["done"]:
            action=status(row)+("还有工单未结，请约技术人员回访。" if open_tickets else "回访时确认服务情况。")
        return answer(f"{name}，{grade(row)}。{action}","跟进建议",[describe(row),"建议先问客户："+row["discovery"]],["最近用量变了吗？","客户嫌贵怎么回？","帮我写条微信"])
    return None


def communication(q,row,topic,answer,tickets):
    short=topic=="short" or bool(re.search("简短|短一点|精简|一句话|简洁",q))
    if topic=="meeting":
        return answer("见面先问：「"+row["discovery"]+"」然后核实近期异常，最后约好谁负责、哪天再联系。","拜访准备",
                      [describe(row),status(row),row["action"] if not row["done"] else "确认上次登记的结果和剩余服务问题。"],
                      ["列出未结工单","帮我写条微信","客户嫌贵怎么回？"])
    due="另外，有部分卡快到期了，哪些设备需要一直在线？" if row["due"] is not None else ""
    if topic in SCENES:
        message,draft=SCENES[topic]
    elif row["done"]:
        message="先核对上次的跟进结果，再问设备使用情况。"
        draft="想回访一下，上次沟通后设备使用还顺利吗？有没有需要我们协助的问题？"
    elif tickets:
        message="先问故障有没有恢复，确认影响范围后再谈续费。"
        draft=f"上次您提到{tickets[0]['subject']}，现在恢复了吗？"+row["discovery"]+"我来协调技术同事一起看一下。"
    else:
        message="先问设备的实际使用情况，再确认下一步安排。"
        draft=SCRIPTS[row["segment"]]
    if due and row["segment"]!="renew" and not short and topic not in SCENES and not row["done"]:
        draft+=due
    if short:
        draft=draft.partition("？")[0]+"？" if "？" in draft else draft.split("。")[0]+"。"
    channel="电话开场" if topic=="call" else "短信草稿" if "短信" in q else "微信草稿" if topic in ("sms","short") else "回复建议"
    greeting="" if topic in SCENES and topic!="unreachable" else "您好，我是联通客户经理。"
    result=answer(message,channel,["发送前请核对客户情况，系统不会代发。"],
                  (["再短一点"] if not short else [])+(["客户嫌贵怎么回？"] if topic!="price" else ["怎么提交回执？"])+["这户有回执吗？"],greeting+draft)
    if not short:
        result["previous"]=topic
    return result


def intent(q,previous):
    options=[
        ("unreachable",r"联系不上|打不通|不接电话|没接电话|电话.*没接|一直不回"),
        ("estimate",r"(如果|假如|假设|要是|模拟|试算|解决后|处理后|消警之?后|续约之?后).*(多少分|降|变|剩|风险|会怎样|会怎么样|分数)|降到多少分|降几分"),
        ("price",r"嫌贵|贵了|太贵|价格高|价格太|降价|打折|优惠|便宜|超预算|压价|费用高|费用太高|嫌.*贵|资费贵"),
        ("rival",r"退网|销户|销卡|转网|跳槽|换(运营商|网|友商|移动|电信)|竞品|竞争对手|友商|别家"),
        ("later",r"再考虑|没时间|不方便|下次再|不想续|不愿意续|不续了|改天|没预算|暂时不|拒绝.*怎"),
        ("service",r"(网络问题|掉线|离线|断网|信号差|网络差|信号不好|投诉).*(怎么|咋|回复|处理|回话)|客户说.*(掉线|离线|故障|信号)"),
        ("sms",r"短信|微信|发给|文案|写.{0,5}(消息|通知|提醒)|发个消息"),
        ("short",r"短一点|简短|短点|精简|换个说法|口语|一句话|简单点"),
        ("meeting",r"拜访|会前|见客户|上门|见面|面谈|走访|面访"),
        ("call",r"电话|外呼|开场|开口|(?:怎么|如何|咋)(说|聊|谈|沟通|回|问|联系)|说点什么|说些什么|跟.*说什么|怎么(和|跟).*?(聊|谈|沟通|说)|如何(和|跟).*?(聊|谈|沟通|说)|话术|提词|打给他"),
        ("cost",r"调档|划算|报价|扩容.*(建议|合适|合算|多少钱|值得|成本)|超套费.*多少"),
        ("receipt",r"回执|跟进记录|结果如何|续约了吗|续约[金了]|续了|签了|续费了吗|消警[了没]|有没有消警|是否.*消警|处理了吗|派[了单]|跟进到|回复了吗|跟进情况|进展|约的哪天"),
        ("needs",r"需求|诉求|最想要|最看重|看重什么|关心|在意|偏好|商机|痛点|担心"),
        ("deadline",r"几号到期|何时到期|什么时候.*(停|到期)|到期日|哪天.*(到期|停)|到期.*(几张|多少张)|还有几天|哪天停用"),
        ("figures",r"沉默率|多少张|卡数|谁负责|多少卡|有几张|敞口|零流量|有几张卡|几张卡"),
        ("ticket",r"工单|投诉|故障|服务记录"),
        ("trend",r"上个月|上月|环比|趋势|近.{0,4}(月|季)|波动|变化|下滑|下降|用量|流量|连接数|账单|月费"),
        ("score",r"为什么|为啥|为何|凭啥|排在|排第|怎么.*分|评分|扣分|加分|多少分|[0-9]分|风险分|分数|分高|依据|原因|风险点|凭什么|怎么算"),
        ("profile",r"画像|介绍|这[户家]|这个客户|这个企业|该户|什么样的客户|什么业务|留住|挽回|怎么保住|挽留|值不值得|怎么跟|该做啥|资料|建议|分析|情况|诉求|需求|谁负责|客户经理|注意|商机|判断|计划|优先|做什么|怎么办|跟进|维护|怎么做|策略|方案|下一步|处理|挽留|风险|重点|情况|怎么看|查一下|评估|要不要|续不续"),
    ]
    for name, pattern in options:
        if re.search(pattern,q):
            if name=="short" and previous in SCENES:
                return previous
            return name
    return ""


def compare(first,second):
    a,b=sorted((first,second),key=lambda r:(r["done"],-r["priority"],-r["fee"],r["task"]))
    lines=[]
    for r in (a,b):
        deadline=f"距停用 {r['due']} 天" if r["due"] is not None else "没有临期停用提醒"
        lines.append(f"{display(r)} · {grade(r)}　风险 {r['score']} 分，月费 {r['fee']:,.2f} 元，{deadline}，{sum(t['open'] for t in r['tickets'])} 件未结工单。跟进分 {r['priority']:g}。")
    return reply(("两户都已办结，可对照回执复核。" if a["done"] else "按当前跟进顺序，先联系"+display(a)+"。"+a["action"]),
                 "客户对比",[a,b],evidence=lines+["先看是否办结，再按风险、月费、临期和未结预警计算的跟进分排序。"],focus=a)


def overview(q,rows,scope):
    progress=retention_api.summary(rows)
    active=sorted((r for r in rows if not r["done"]),key=lambda r:(-r["priority"],-r["fee"],r["task"]))
    urgent=[x for x in active if grade(x)=="P0"]
    if re.search("月费.*(最多|最高|排名|前|top)|按月费|最高月费|最值钱",q):
        n=re.search(r"(?:前|top)(\d+)",q)
        by_fee=sorted(rows,key=lambda r:-r["fee"])
        top=by_fee[:min(20,max(1,int(n[1])) if n else 5)]
        return reply(f"{scope}按月费从高到低排列。","月费排名",top,total=len(rows),
                     evidence=[f"{display(r)} · {r['fee']:,.2f} 元" for r in top],focus=top[0] if top else None)
    if re.search("总共多少户|一共多少户|一共多少张|客户总数|有多少客户|总共有几户|多少个客户|多少家客户|总卡量|多少户客户|客户有多少|多少张卡|一共几张卡|卡总数|多少客户",q) and not re.search("预付|后付|到期|激活|沉默|流失|工单|超套|高风险|已续|回访|宽限",q):
        return reply(f"{scope}共 {len(rows):,} 户客户，{progress['cards']:,} 张卡。","客户规模",total=len(rows))
    if re.search("最近.*回执|谁.*(回执|反馈)|回执情况|派单情况|已派单|没回执|未回执|谁还没回|待反馈|待回执|已派未回",q):
        waiting=bool(re.search("派单|未回|没回|待反馈|待回执",q))
        recent=sorted((r for r in rows if r["outcome"] and ((r["outcome"]=="assigned")==waiting)),key=lambda r:-r["seq"])
        text="已派单，等待回执" if waiting else "已收到跟进结果"
        return reply(f"{scope}共 {len(recent)} 户{text}。","回执情况",recent[:5],total=len(recent),
                     evidence=[display(r)+" · "+status(r) for r in recent[:5]])
    if re.search("已续约|总共续|续约金额|续约了多少|续约率|续了多少|签了多少|回执情况|最近.*回执|已经续费|合同金额",q) and not re.search("晨会|简报|复盘|日报",q):
        signed=sorted((r for r in rows if r["outcome"]=="renewed"),key=lambda r:-r["seq"])
        rate=progress["renewal_pct"]
        return reply(f"{scope}已登记续约 {len(signed)} 户，合同金额 {progress['revenue']:,} 元。"+(f"明确表态的客户中，续约率为 {rate:g}%。" if rate is not None else "还没有明确的续约或拒绝结果，暂时无法计算续约率。"),
                     "续约进度",signed[:5],total=len(signed),evidence=["只统计已登记的续约回执，不含演示动画中的金额或预测收入。"])
    if re.search("晨会|早会|简报|复盘|日报|汇报|总结|全局|整体|概况|大盘|经营情况|进度如何|工作报告|周报|今日情况|总体情况|汇总一下",q):
        text=(f"{scope}共 {len(rows):,} 户，{progress['high']} 户高风险待跟进，{progress['opportunities']} 户可评估扩容。"
              f"已跟进 {progress['followed']} 户，已续约 {progress['renewed']} 户，合同金额 {progress['revenue']:,} 元。")
        return reply(text,"晨会简报",active[:3],total=len(rows),
                     evidence=[f"优先联系 {len(urgent)} 户 P0 客户。"]+([display(active[0])+"："+active[0]["action"]] if active else []),
                     follow=["今天先联系谁？","已续约多少户？","哪些客户有扩容机会？"])
    if re.search("先(找谁|联系谁|打给谁|跟谁|去哪|拜访谁|处理谁|回访谁|给谁)|今日待办|今日跟进|工作计划|今天.*(找谁|做什么|联系谁|联系哪|跟谁|任务|要跟|安排|干什么|打给谁|待办)|优先.*(客户|联系|跟进|谁)|联系顺序|待办清单|最值得|p[012]|最该联系",q):
        level=re.search("p[012]",q)
        if level:
            active=[r for r in active if grade(r)==level[0].upper()]
        count=re.search(r"(?:前|top)(\d+)",q)
        top=min(20,max(1,int(count[1]))) if count else 5
        title=f"{scope}符合条件的待办有 {len(active)} 户。"
        if active:
            title+=f"建议先联系{display(active[0])}。"+active[0]["action"]
        return reply(title,"联系顺序",active[:top],total=len(active),focus=active[0] if active else None,
                     follow=["第一户为什么排第一？","帮第一户写条微信","给我一份晨会简报"] if active else START)


def resolve(c, body):
    q=re.sub(r"[\s，,？?。！!]", "",unicodedata.normalize("NFKC",body.question)).lower()
    q=re.sub(r"(前|top)([一二三四五六七八九十])(?=户|名|位|个|家|$)",lambda m:m[1]+str("零一二三四五六七八九十".index(m[2])),q)
    manager=body.manager if body.manager!="all" else ""
    records=book(c)
    demo=db.get(c,"source")=="simulate"
    rows=[r for r in records.values() if not manager or r["manager"]==manager]
    def finish(answer):
        answer.update(ref=db.get(c,"ref"),demo=demo)
        return answer

    if not q or re.search(r"电话号|手机号|联系方式|iccid|msisdn|真实姓名|客户全名|完整卡号|身份证|密钥|api.?key|(?<!\d)\d{11,}(?!\d)",q):
        return finish(reply("请用客户编号查询业务情况。这里不提供完整卡号、私人联系方式或凭据。","查询范围"))
    if re.search(r"(帮我|替我|直接|马上|立刻|给我).*(派单|消警|销警|发短信|发送|提交|修改|删除|标记|设为|登记续约)",q) and "怎么" not in q:
        return finish(reply("没有执行操作。请在客户页面核对信息后手动确认派单、发送或消警。可以先让我起草短信。","操作确认",follow=["怎么派单？","帮我写条短信"]))
    chosen,bad=reference(q,rows)
    if bad:
        return finish(reply("在当前经理和批次下，没有找到唯一匹配的客户。请核对编号，或从跟进清单选中客户。","核对客户"))
    current=records.get(body.task)
    if current and manager and current["manager"]!=manager:
        current=None
    alert=None
    if body.alert_id:
        alert=next((a for a in db.load(c)["alerts"] if a["alert_id"]==body.alert_id and (not manager or a["account_manager"]==manager)),None)
        current=next((r for r in rows if alert and (r["customer_id"],r["manager"])==(alert["customer_id"],alert["account_manager"])),None)
    if not chosen:
        positions=re.findall(r"第([一二三四五六七八九十]|\d{1,2})(?:家|个|户|位|名)",q)
        for num in positions:
            i=int(num) if num.isdigit() else "零一二三四五六七八九十".index(num)
            pick=records.get(body.candidates[i-1]) if 0<i<=len(body.candidates) else None
            if not pick or (manager and manager!=pick["manager"]):
                return finish(reply("上一份清单里找不到这户。请核对序号或重新查询。","核对客户"))
            if pick not in chosen:
                chosen.append(pick)
    if len(chosen)==1 and current and current!=chosen[0] and re.search("和这户|和当前|这户和|相比|那.*比",q):
        chosen.append(current)
    if len(chosen)==2:
        return finish(compare(*chosen))
    if len(chosen)>2:
        return finish(reply("请一次选两户比较，例如「1354 和 424 先联系谁」。","客户对比"))
    topic=intent(q,body.previous)
    if body.alert_id and not chosen and re.search("这(条|笔|单)|该预警|为什么预警|怎么处理|怎么处置|触发原因|如何处理|联系哪个部门",q) and topic not in {"estimate","receipt","price","service","rival","later","sms","call"}:
        if not alert or not current:
            return finish(reply("当前清单里找不到这条预警，请重新选择。","核对客户"))
        detail=advisor.template(alert)
        closed=alert["status"]=="resolved"
        text=("这条预警已经消除。原因为" if closed else "这条预警的原因是")+detail["root_cause"]+"。"
        evidence=["已消警，无需重复处理。"] if closed else [detail["financial_tip"],*detail["action_steps"],"可联系"+detail["synergy_dept"]+"。"]
        return finish(reply(text,"预警详情",[current],evidence=evidence,focus=current,follow=["这户有回执吗？","这户还有哪些工单？"]))
    if not chosen and topic!="estimate":
        help_answer=guide(q,db.rules(c))
        if help_answer:
            return finish(help_answer)
    names={r["manager"] for r in records.values() if r["manager"]}
    specified=next((m for m in sorted(names,key=len,reverse=True) if re.split(r"[(（]",m)[0] in q),None)
    if manager and specified and manager!=specified:
        return finish(reply("当前只查看所选经理的记录。请先切换经理，再查询对应客户。","查询范围"))
    industry=next((s for s in sorted({r["industry"] for r in rows if r["industry"]},key=len,reverse=True) if s in q),None)
    customer=chosen[0] if chosen else current
    individual=bool(chosen or re.search("这户|这家|这个客户|该客户|该户|他|她|它|此客户|当前客户|刚才那|上一户|这位",q))
    if not specified and re.search(r"[赵钱孙李周吴郑王冯陈张刘杨黄徐朱马胡何郭林罗]经理",q):
        return finish(reply("请用页面显示的经理全名查询，或先在右上角选择经理。","核对经理"))
    high=bool(re.search(r"高风险|风险(最|较)高|谁.*续约风险|风险.*(前|top)\d+|风险最大|最危险|容易流失|快流失",q))
    if re.search("共享池|超套|后付费|预付费|激活宽限|高危预警",q):
        high=False
    if not individual:
        scoped=[r for r in rows if (not specified or r["manager"]==specified) and (not industry or r["industry"]==industry)]
        scope="".join(x for x in (manager or specified, industry) if x) or "本批"
        broad=None if high else overview(q,scoped,scope)
        if broad:
            return finish(broad)
    is_list=bool(re.search(r"(?:top|前)[一二三四五六七八九十\d]|哪些|几户|多少户|多少家|哪个客户|名单|清单|排名|最多|最高|超\d|至少\d|超过\d|t-?(3|15)|多少张|几张|所有|全部|最危险|低于\d|大于\d",q))
    if body.previous in SCENES and re.search("简短|短点|短一点|精简|一句话",q):
        topic=body.previous
    if not individual and (high or is_list or (topic not in SCENES and topic not in ("call","meeting","sms","short","cost","estimate"))):
        if high or is_list or specified or industry or not topic or q in ["流量下降","投诉","工单","回访","扩容","流失","异网迁移意向"]:
            found=retention_api.ask(c,q+("流失" if high and "流失" not in q else ""),manager)
            if found:
                found.pop("question",None)
                found.update(context_task=found["customers"][0]["task"] if found["customers"] else "",topic="客户清单",suggestions=["第一户为什么排第一？","帮第一户写条短信"] if found["customers"] else START)
                return finish(found)
            if re.search(r"超套|后付|共享池|预付|续费|停用|到期|临期|t-?(?:3|15)|宽限|激活|沉默|敞口|告警|预警|已处理|已消警|待处理|高危|风险最高|卡数",q):
                result=advisor.query(q,db.load(c),manager)
                result.pop("question",None)
                return finish(result)
    if topic=="score" and chosen and re.search("排在|排第",q) and not re.search("为啥|为何|为什么|凭啥|原因",q):
        topic="profile"
    if not topic and chosen and re.fullmatch(r"(那|客户|查|查下|看|查看|客户编号|编号|查一下|看看)?(\d+(号|号客户|这户)?|第[一二三四五六七八九十\d]+[户位名个家])(呢|怎么样)?",q):
        topic="profile"
    if not topic:
        return finish(reply("没找到能回答这个问题的记录。"+HELP,"查询范围"))
    if topic=="score" and not customer and re.search("风险分|流失分|评分|流失风险",q):
        return finish(reply("流失风险按已触发的项目加分，最高 100 分。70 分起列为高风险。这个分数用于安排跟进，不代表实际流失概率。选中一户再问，能看到每项加了几分。","评分说明"))
    if not customer:
        return finish(reply("请选中一户，或在问题中带上客户编号。比如「1354 近三个月用量怎么变了？」","选择客户"))
    alerts=[a for a in db.load(c)["alerts"] if a["customer_id"]==customer["customer_id"] and a["account_manager"]==customer["manager"]]
    return finish(customer_answer(q,customer,demo,topic,alerts))


def answer_local(body, online=False):
    from . import dialogue
    with db.connect(True, query_audit_only=True) as c:
        result=resolve(c,body)
        if online:
            context=dialogue.prepare(c,body,result)
            if context:
                result["_context"]=context
        db.audit(c,"ai_query",f"业务查询命中{result['matched_count']}条")
        return result
