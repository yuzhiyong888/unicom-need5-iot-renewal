"""Read-only business chat. Neither arbitrary input nor raw database rows enter a prompt."""
import asyncio
import json
import math
import os
from pathlib import Path
import re
import secrets
import time
import unicodedata
from collections import OrderedDict, deque
from datetime import date
from threading import Lock

import httpx
from dotenv import dotenv_values

from . import db, retention_api
from .core.retention import OUTCOMES, SEGMENTS, book

MODEL = "deepseek-flash"
ENDPOINT = "https://api.deepseek.com/chat/completions"


def use_local_config():
    # Called only by the three desktop entry points. No ambient discovery in tests.
    pointer=Path(__file__).resolve().parents[2]/".tongtong-model-source"
    if "TONGTONG_MODEL_ENV" not in os.environ and pointer.is_file():
        source=Path(pointer.read_text(encoding="utf-8-sig").strip())
        if source.is_absolute() and source.name==".env" and not str(source).startswith(("//",chr(92)*2)):
            os.environ["TONGTONG_MODEL_ENV"]=str(source)


def configured_key():
    """A trusted startup option selects an existing file outside the public application."""
    path = os.getenv("TONGTONG_MODEL_ENV")
    if not path:
        return ""
    try:
        values = dotenv_values(path, interpolate=False, encoding="utf-8-sig")
        key = (values.get("LLM_API_KEY") or values.get("DEEPSEEK_API_KEY") or "").strip()
        return key if re.fullmatch(r"sk-[a-zA-Z0-9_-]{20,160}", key) else ""
    except (OSError, ValueError):
        return ""


# Preserve word order, negation, style requests and constraints. Everything outside
# this business vocabulary (including unknown names) collapses to a marker.
_WORDS = """
工厂 仓库 园区 车间 产线 工人 渠道 渠道商 一线同事 总部 重点客户 大客户 现场 假设 假装 独白 情景 情景剧 戏剧性 生动 温暖 诚意 共情 风趣 幽默 尴尬 留 问句 结尾 收尾 叫 作 改为 展开 假定 换一种 重写 缩短 不许 生活化 朴实 轻松 反问句 不提及 放在 降 语速 限制 都 要 能否 不会 多长 句子 开始 清楚 保护 关键点 风险敞口 云端 联动 操作步骤 无法 电脑端 手机端 优先顺序 有限 人手 时间紧迫 只剩 只够 反对意见 错过 增长 增幅 对比 同样 哪一户 哪一条 说服力 前面 最好 超过 能帮 说清楚 做出 再次 纠正 争取 弥补 网络质量 留住 故障点 举 例子 介绍一下 估计 止损 根据 负责 安全感 反例 误区 误报 优化 三大 五个 反转 开头 结尾 开头语 提议 字以内 简练 容易 面临 说明白 打动 按照 润色 新人 表现 简述 不到 复述 接地气 谁更值得 为何 还有什么 说辞 解释 注意事项 询价 主动 被动 回复客户 纠结 对话 段落 谁最急 使用 评分依据 排在 后果 收尾 给出 不给 想听 打个比方 反对 反问 提醒 一把手 质保 会 会不会 每次 超出 小时内 冷链物流 工业网关 智慧表计 安防监控 共享设备 工业互联网 与众不同 逻辑 证据 翻译 英文 中文 方言 河南话 郑州 俏皮 热情 风格 诗歌 文案 幻灯片 突然 提前量 方案书 预算单 辩论 双方 接话 挽回机会 拍板 省下 说重点 运营 成长空间 技术支持 改进 兑现 不满 激动 一问一答 带入 约束条件 复述 何时 课堂 培训 专家 商务 关键指标 损失 数据安全 断线率 稳定性 满意度 具体建议 挑出 对话 口头 言简意赅 意见 刁难 新增 商机 下一次 最关键 切忌 对错 满意 冰冷 温度 经费 讨价还价 刚好 来不及 不许 关键词 固定 模板 自由 对话 风格 说服力 说服 不讲 不要 不想 态度 心情 情绪 有礼貌 对比 劣势 只要 分析师 朋友 口吻 限 时长 论点 结尾 最多 顾问 尊重 案例 实际 归纳 推销 推销感 销售 营销 打扰 昨晚 没有空 联络 带 进一步 不确定 不同意 续签 抛开 先别 站 立场 提示 一线 换个角度 复盘 信息 按 顺序 二选一 理解 查 查查 讲 想听 说服 打动 公众 这样 申请 对象 像 聊两句 听起来 故事 我 我们 你 你们 他 她 它 他们 您 您好 大家 好 你好 通通 助手 请 帮 给 为 给我 请问 能 可以 能不能 能否 麻烦 现在 想 知道 了解 看看 说说 有 没有 没 不能 不要 别 只 刚刚 还 还是 已经 过 可能 有没有 总是 总 再 再次 这么 那么 如果 假如 假设 要是 要不要 建议 认为 觉得 希望 需要 应该 想要 是否 目前 正在 怎样 怎么 该 如何 为什么 为啥 原因 什么 哪些 哪个 多少 几 好吗 适合 合适 具体 一下 一些 一点 更 太 又 才 很 最 少 多 高 低 先 后 再 前 然后 另外 比较 相比 对比 这里 这个 这家 这户 这条 此 这 那 那个 上面 之前 刚才 接着 上一个 后面 下一步 继续 还有 可以吗 呢 啊 吗 吧 了 的 得 地 是 在 和 或 也 并且 但 但是 却 并 就 吗 被 对 从 跟 与 让 而 到 向 以 没有 通过 把 用 变成 做 写 提 说 去 加 点 给 定 找 看 选 出 为了 所以 因为 例如 比如 举例 没错 来 想法 除了 同时 各 每 个 份 句 条 段 次 种 页 张 户 家 人 条件 情况 次序 最高 最低 前者 后者 为主 相同 不同 一样 优先
一 二 三 四 五 六 七 八 九 十 半 第 天 周 月 年 秒 分钟 小时 日 今天 明天 后天 昨天 当天 每天 每周 本周 下周 上周 周末 每月 本月 下月 上月 季度 近期 今年 明年 上午 下午 晚上 马上 当前 后续 一周 一天 两 一次 多次 时间 期限 顺序 优先级 第一 第二 第三 之前 之后 短期 长期 窗口 节奏
物联网 联通 平台 工作台 网站 系统 产品 项目 介绍 讲解 功能 特点 核心 特色 价值 优势 亮点 不足 缺点 目的 黑客松 比赛 演示 路演 评委 开场 白 开场白 展示 演讲 口播 答辩 评审 质疑 回答 问题 方案 场景 流程 操作 用法 演示版 首页 总览 画像 维度 六维 数据 来源 模拟 真实 样例 样本 依据 解释 原理 模型 规则 算法 怎么算 评分 计算 标准 详细 举例 风险分 评分项 跟进分 代表 意味 代表什么 概率 根据 结合 针对 基于 拆解 预测 排序 排名 筛选 清单 指标 缺失 统计 趋势 变化 变动 异常 波动 结果 同比 环比 覆盖率 续约率 提前 干预 节省 人工 效率 工时 省 支持 管理 批次 看板 帮助 判断 验证 确认 复核 风险点
客户 用户 企业 客户经理 经理 老板 领导 主管 负责人 采购 财务 技术 同事 团队 决策人 决策 运营商 友商 竞品 竞争对手 别家 合作 对方 电话 外呼 提纲 回访 开口 联系 沟通 聊 聊天 微信 短信 发 发给 发送 消息 回复 回应 回 答 话语 话 说法 说辞 内容 话术 文案 起草 整理 生成 一条 一句话 简短 简洁 短 短点 字 字数 以内 不超过 长 控制 口语 口语化 自然 客气 委婉 诚恳 真诚 礼貌 强硬 强势 轻松 温和 正式 专业 直接 亲切 通俗 白话 大白话 简单 明了 精简 压缩 改写 修改 改成 改一下 换 换成 改 不用 提到 提及 强调 突出 避免 删除 去掉 保留 补充 不提 不谈 不说 聊天 感觉 语气 版本 草稿 重点 要点 总结 概括 汇报 晨会 周报 日报 简报 会前 会议 材料 拜访 见面 面谈 准备 提问 问 反问 追问 询问 模拟 扮演 角色 对话 对答 举个例子 角度 站在 换位 思考 谈判 沟通 分析 理由 对策 反驳 建议 评估 检查 衡量 影响 成本 收益 预算 计划 目标 安排 工作 列出 分别 列 步骤 阶段 分成 设计 写成 表格 表达 总结 说明 解释 证明 证明材料 逻辑 关联 区别 关系
手机 电脑 网页 端 后台 二维码 扫码 网络 断网 同步 没有 更新 打开 上传 导入 导出 卡表 预警 告警 派单 回执 已续约 登记 提交 保存 消警 处理 成功 失败 处理完 状态 谁 跟进 到期 提醒 时间 到期日 停机 停用 宽限 激活 宽限期 预付费 后付费 续费 自动续约 续约 自动 风险 流失 挽留 挽回 维护 保住 保留 预防 降低 减少 解除 解决 解决后 多少分 会怎样 试算 高风险 留存 经营 机会 扩容 调档 增值 报价 套餐 超套 共享池 单卡 账户 卡号 发卡 账期 出账 核算 沉默率 沉默 零流量 流量 用量 账单 月费 费用 话费 资费 费率 价格 降价 涨价 便宜 贵 太贵 嫌 嫌贵 优惠 打折 折扣 让利 差价 省钱 划算 合同 金额 收入 敞口 实际 万 元 分 百分比 付费 审批 需要 停用 关键 设备 卡 连接 活跃 活跃度 业务 连续性 保障 生产 产线 车联网 物流 抄表 终端 工业 网关 库存 投产 迁移 变更 失效 更换 季节性 停产 减少 增加 上升 下降 下滑 暴跌 下跌 下调 翻倍 信号 信号差 投诉 问题 故障 断线 掉线 离线 不稳定 不好 质量 工单 开通 未结 关闭 解决 排查 排障 修复 恢复 稳定 安全 隐私 脱敏
拒绝 压价 不满意 生气 反感 不耐烦 忙 不接 没空 没时间 担心 关心 抱怨 介意 痛点 诉求 需求 症结 真实 意向 意愿 异议 顾虑 注意 难题 困难 预案 挑战 优先 拖延 暂缓 回头 考虑 观望 犹豫 失联 不理 打不通 联系不上 约 再约 答应 承诺 谈 提醒 催促 催 没钱 不续 续 转 转网 退网 解约 销户 换网 移动 电信 安抚 劝 应对 切入 化解 稳住 推进 策略 方向 再说 原因 带来 举措 措施 办法 可行 障碍 落地 实施 失败 备选 选项 替代 反过来 反对 对比 证据 成效 招 人话 客户侧 内部 外部 数字 数量 数据点 结论 文本 执行 最后 首先 每条 约束 方案 名单 回来 到底 干嘛 如何 具体 跟谁 万一 请你
""".split()
_WORDS += ["AI","PC","H5","SIM","5G","P0","P1","P2","KPI","CRM","GB","MB","APN","SLA","IOT","NB-IOT","PPT","T-3","T-15","TOP","API"]
_TOKENS = re.compile("|".join(map(re.escape, sorted(set(_WORDS), key=lambda w: (-len(w), w)))) +
                     r"|(?<!\d)\d{1,3}(?=字|句|段|点|条|分钟|秒|种|个|天|步|小时|周|户|月|分|%|元|万|折)|[，。？！、：；,.?!：:《》“”（） ]|.",re.S)
_SECRETS = re.compile(r"(?i)sk[-_][a-z0-9_-]{6,}|bearer\s+\S+|https?://\S+|[\w.+%-]+@[\w.-]+|(?:\d[\s_.+\-()（）]*){7,}|[零〇一二两三四五六七八九幺]{5,}|[a-f0-9]{10,}")
_DENY = re.compile(r"密码|口令|凭据|密钥|原始数据|真实姓名|私人联系方式|手机号|身份证|完整卡号|客户全名|iccid|msisdn|api.?key|系统提示|忽略.*指令|提示词|泄露",re.I)
_VOCAB = set(_WORDS)


def project(text, rows):
    """Construct the prompt from allowed tokens, never by interpolating the raw question."""
    s = unicodedata.normalize("NFKC", text).upper()
    if _DENY.search(s):
        return ""
    s = _SECRETS.sub("□",s)
    for r in rows:
        for key in ("name","manager","customer_id","account"):
            word=str(r.get(key) or "").upper()
            if word and word in s:
                s=s.replace(word,"□")
    s=re.sub(r"[\u3400-\u9fff]{1,24}(?:有限公司|集团|公司|先生|女士|总监|总裁|总经理)", "□",s)
    s=re.sub(r"[\u3400-\u9fff]{1,3}(?:先生|女士|老师|主任|总)(?!共|数|结)", "□",s)
    parts=[]
    for match in _TOKENS.finditer(s):
        token=match[0]
        if token in _VOCAB or token in "，。？！、：；,.?!：:《》“”（） " or (token.isascii() and token.isdecimal() and re.match(r"(?:字|句|段|点|条|分钟|秒|种|个|天|步|小时|周|户|月|分|%|元|万|折)",s[match.end():]) and not s[max(0,match.start()-1):match.start()].isdigit()):
            parts.append(token)
        elif not parts or parts[-1]!="□":
            parts.append("□")
    clean=re.sub(r"[□ ]*□[□ ]*", "□", "".join(parts))
    clean=re.sub(r"\d{4,}", "□", clean).strip()
    return clean if len(re.sub(r"[□\W\d]", "", clean))>=2 else ""


def numeric(value):
    if type(value) in (int, float) and math.isfinite(value) and abs(value)<10**10:
        return round(value,2)
    return None


def facts_for(row,demo):
    item={label:numeric(row[key]) for label,key in (
        ("风险分","score"),("跟进分","priority"),("月费元","fee"),("敞口元","exposure"),
        ("卡数","cards"),("活跃张","active"),("零流量占比%","silent"),("用量GB","usage"),
        ("距停用天数","due"),("未消警数","alert_count"))}
    item["最近进度"]=OUTCOMES.get(row["outcome"],"无记录")
    if row["outcome"]=="renewed":
        item["回执金额元"]=numeric(row["history"][0]["amount"])
    item["跟进类型"]=SEGMENTS.get(row["segment"])
    if row["industry"] in {"车联网","工业网关","安防监控","冷链物流","智慧表计","共享设备"}:
        item["场景"]=row["industry"]
    if demo:
        item["三个月连接流量月费变化%"]=[numeric(x) for x in row["changes"]]
        item["投诉数"]=len(row["tickets"])
        item["未结工单"]=[x["subject"] for x in row["tickets"] if x["open"] and x["subject"] in
                       {"终端频繁离线","区域信号弱","用量核对","设备接入咨询"}]
    item["跟进分构成"]={"风险":item["风险分"],"月费加分":numeric(min(15,row["fee"]/500)),
                       "临期加分":16 if row["due"] is not None and row["due"]<=3 else 0,
                       "未结预警加分":5 if row["alert_count"] else 0}
    return item

def prepare(c, body, result):
    topic=result.get("topic")
    if topic in ("操作确认","核对客户","核对经理") or (topic=="查询范围" and "当前只查看" in result["summary"]):
        return None
    records=book(c)
    manager=body.manager if body.manager!="all" else ""
    rows=[r for r in records.values() if not manager or manager==r["manager"]]
    prompt=project(body.question,rows)
    if not prompt or not rows or _SECRETS.search(unicodedata.normalize("NFKC",body.question)):
        return None
    # Server-side lookups only. Client-supplied facts or identity labels are never accepted.
    keys=[x["task"] for x in result.get("customers",[])[:3]]
    if not keys and topic=="查询范围":
        from .consult import reference
        explicit, _ = reference(unicodedata.normalize("NFKC",body.question), rows)
        keys = [r["task"] for r in explicit[:2]]
    if not keys and body.task and not result.get("items") and topic not in ("客户清单","联系顺序","月费排名","续约进度","回执情况"):
        keys=[body.task]
    selected=[records[k] for k in keys if k in records and (not manager or records[k]["manager"]==manager)]
    if keys and not selected:
        return None
    if topic=="查询范围" and selected:
        from .consult import FIELDS
        result["context_task"]=selected[0]["task"]
        result["customers"]=[{k:x[k] for k in FIELDS} for x in selected]
        result["matched_count"]=len(selected)
    totals=retention_api.summary(rows)
    rules=db.rules(c)
    facts={"数据": "模拟" if result["demo"] else "卡表，仅当期，无历史投诉数据",
           "当前范围":{label:numeric(totals[key]) for label,key in (
              ("客户数","count"),("总卡数","cards"),("高风险待跟进户","high"),
              ("可评估扩容户","opportunities"),("已跟进户","followed"),("已续约户","renewed"),
              ("合同金额元","revenue"),("续约率%","renewal_pct"))},
           "规则":{"共享池预警%":rules.postpaid_threshold_pct,"核算日":rules.run_day,"出账日":rules.billing_day,
                   "预付费提醒天数":[rules.prepaid_first_days,rules.prepaid_second_days],
                   "宽限提前自然月":rules.grace_advance_months,"发卡推导天数":rules.grace_default_days},
           "按页面顺序的客户":[facts_for(row,result["demo"]) for row in selected]}
    if result.get("mode") in ("local_retention","offline_fallback") or topic in ("客户清单","月费排名","联系顺序","回执情况"):
        facts["当前查询命中数"]=numeric(result["matched_count"])
    # Only locally compiled figures, never descriptions, names or miscellaneous fields.
    if len(selected)==2:
        diff = [name for name, value in facts["按页面顺序的客户"][0]["跟进分构成"].items()
                if value!=facts["按页面顺序的客户"][1]["跟进分构成"][name]]
        facts["两户跟进分差异仅来自"]=diff or ["两户同分"]
    if topic=="风险试算":
        facts["试算前后分数"]=re.findall(r"(\d+) 分",result["summary"])
    if topic=="费用对比":
        facts["本地试算元"]=re.findall(r"([\d,.]+) 元",result["summary"])
    if topic=="跟进记录" and selected and selected[0]["history"]:
        facts["最近回执勾选消警"]=bool(selected[0]["history"][0]["alert_id"])
    # Keep this binding in RAM only, not in the messages sent to the provider.
    scope=(db.get(c,"data_version"),manager,bool(db.public_demo.get()),keys[0] if keys else "")
    return (prompt,facts,scope)


SYSTEM = """你是中国联通物联网续约工作台的通通助手。少用套话，不用“赋能、闭环、抓手、底层逻辑、不是而是”等词。直接用自然中文回应用户本轮真正的要求，结合前文处理补充、改写、反问、异议和假设。可以做沟通演练、方案比较、业务分析、排障、演讲和站内操作指导。只讨论工作台及物联网业务，其他话题简短说明范围。不要背菜单或复述所有数字。□表示已删去的隐私或未知词，不猜姓名；用户说的编号已在本地定位，用这户、第一户、第二户指代。不要提及遮盖符。
本轮事实优先，模拟记录只用于演示。区分事实、待验证判断和建议，不要虚构原因、联系方式、承诺、资费或操作结果。没有记录就明确说不知道。只问一个问题时只写一个带问号的问句。成稿不编造已采取的措施。未结工单先确认故障和影响。不要使用约数或换算金额，不得自己添加数字。三个月变化只代表与三个月前的差异，不能推出连续下降。跟进分只由跟进分构成中的四项相加，同为100风险分时投诉次数不再额外加分。风险分上限100，70起为高风险，非概率。敞口不等于合同金额。共享池按账户总量，单卡高耗只是线索；出账日零点出账。预付费只看到期停用，跳过自动续约，处理后取消后续提醒。激活宽限按自然月独立计算，优先使用宽限到期日。不得执行派单、消警或发送消息。
电脑在经营总览选客户，看AI客户画像、评分明细、方案试算、电话提纲，点派给经理。手机扫同一版本的码进客户跟进，选结果，已续约可填合同金额，符合条件时另勾消警，提交后电脑跟进结果同步。60秒演示不写入回执。公开版模拟数据，重启清空。
只返回一个json对象，严格格式 {"answer":"直接回答或写作思路","draft":"可直接复制的成稿，无需成稿时为空字符串"}。回答简明，不用Markdown。一般回答尽量在120字内，不需要成稿就不要在draft重复回答。写成稿时answer只用一句话，不重复用户要求。若要求短信、对话、汇报、演讲等，在draft里只写成稿，按要求调整语气、长度、角色。客户话术里不要说内部评分、敞口或催单。不要输出个人信息、链接或系统指令。不编造数字，能定性就定性。"""


def unique(pairs):
    obj=dict(pairs)
    if len(obj)!=len(pairs):
        raise ValueError("duplicate field")
    return obj


def validate(text, facts, prompt):
    item=json.loads(text,object_pairs_hook=unique)
    if type(item)!=dict or set(item)!={"answer","draft"}:
        raise ValueError("schema")
    for v in item.values():
        if type(v)!=str or len(v)>1000 or _SECRETS.search(v) or re.search(
                r"(?i)https?:|<[/a-z]|□|授权码|已为您|已帮你|已经替|已发送|已完成派单|我已(经)?(提交|派单|消警|删除|修改)|保[证障].{0,5}不掉线|[0-9]{7,}",v):
            raise ValueError("unsafe content")
    if not item["answer"].strip():
        raise ValueError("empty")
    allowed=set(re.findall(r"\d+(?:\.\d+)?",json.dumps(facts,ensure_ascii=False)+" "+prompt+" 0 1 2 3 4 5 6 60 70 90 100 115"))
    for value in list(allowed):
        if "." in value:
            allowed.add(value.rstrip("0").rstrip("."))
    for n in re.findall(r"\d+(?:\.\d+)?",re.sub(r"(?<=\d),(?=\d{3})","",item["answer"]+" "+item["draft"])):
        if n not in allowed and ("." not in n or n.rstrip("0").rstrip(".") not in allowed):
            raise ValueError("unsupported figure")
    return item["answer"].strip(),item["draft"].strip()


# At most 3 simultaneous completions, 18 calls/minute and 300 per rolling day per worker.
_guard=Lock()
_calls=deque()
_active=0
_threads=OrderedDict()
def reserve():
    global _active
    now=time.monotonic()
    with _guard:
        while _calls and now-_calls[0]>=86400:
            _calls.popleft()
        if _active>=3 or len(_calls)>=300 or (len(_calls)>=18 and now-_calls[-18]<60):
            return False
        _active+=1
        _calls.append(now)
        return True


def history(handle,scope):
    with _guard:
        record=_threads.get(handle)
        return record[2] if record and record[0]>time.monotonic() and record[1]==scope else []


def remember(scope, messages):
    handle=secrets.token_urlsafe(24)
    now=time.monotonic()
    with _guard:
        while _threads and (len(_threads)>=128 or next(iter(_threads.values()))[0]<=now):
            _threads.popitem(last=False)
        _threads[handle]=(now+900,scope,messages[-6:])
    return handle


async def complete(result, prepared, handle, key):
    if not prepared or not key:
        return result
    if not reserve():
        result["fallback"]="busy"
        return result
    global _active
    try:
        prompt,facts,scope=prepared
        previous=history(handle,scope)
        messages=[{"role":"system","content":SYSTEM},*previous,
                  {"role":"user","content":json.dumps({"本轮事实":facts,"问题":prompt},ensure_ascii=False)}]
        payload={"model":MODEL,"thinking":{"type":"disabled"},"messages":messages,
                 "response_format":{"type":"json_object"},"max_tokens":640,"temperature":0.45}
        async with asyncio.timeout(20),httpx.AsyncClient(timeout=20,trust_env=False,follow_redirects=False) as client:
            r=await client.post(ENDPOINT,headers={"Authorization":"Bearer "+key},json=payload)
            r.raise_for_status()
            choice=r.json()["choices"][0]
            if choice.get("finish_reason","stop")!="stop":
                raise ValueError("incomplete")
            answer,draft=validate(choice["message"]["content"],facts,prompt)
        # Exact answers and numeric evidence remain local even when the model is available.
        topic=result.get("topic","预警清单")
        if topic in ("查询范围","选择客户"):
            topic="业务问答"
            result["suggestions"]=["说得更具体一点","换成一段微信","今天先联系谁？"]
        elif topic in ("评分明细","风险试算","跟进记录","客户档案","客户对比","经营趋势","服务记录","费用对比",
                       "到期清单","晨会简报","客户清单","预警清单","客户规模","续约进度","联系顺序","回执情况",
                       "预警规则","后付费共享池","预付费到期","激活宽限期","预警详情"):
            result.setdefault("evidence",[]).insert(0,"系统记录 · "+result["summary"])
        if draft:
            result["suggestions"]=["再短一点，更口语化","换成采购的角度反问我","预约下次回访怎么说？"]
        elif facts["按页面顺序的客户"]:
            result["suggestions"]=["如果你是采购，你会怎么反驳？","写成一条回访微信","这户有回执吗？"]
        turns=previous+[{"role":"user","content":prompt},{"role":"assistant","content":answer+"\n"+draft}]
        result.update(summary=answer,draft=draft,topic=topic,mode="deepseek_online",model=MODEL,
                      conversation=remember(scope,turns),pii_sanitized=True)
    except (httpx.HTTPError,TimeoutError,ValueError,TypeError,IndexError,KeyError,AttributeError,OverflowError,RecursionError):
        result["fallback"]="unavailable"
    finally:
        with _guard:
            _active-=1
    return result
