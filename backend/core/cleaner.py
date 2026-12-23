"""Text-only import with native Unicom IoT (Jasper) 26-column export support. Drop unknown columns before persistence."""
from decimal import Decimal, InvalidOperation
import re
from difflib import get_close_matches
from io import BytesIO

import numpy as np
import pandas as pd

ALIASES = {
    "iccid": "卡号 SIM卡号 物联卡号 SIM卡ICCID",
    "customer_id": "客户编码 客户编号 客户ID 设备账户",
    "customer_name": "客户名称 客户名 企业名称 单位名称",
    "account_id": "运营商账户ID 账户编号 账户ID 计费账户号 计费账号 账户号 流量池编号 账号 子账户",
    "account_manager": "归属客户经理 客户经理 客户经理姓名 负责人",
    "billing_mode": "计费模式 付费方式 计费方式 业务类型",
    "msisdn": "物联卡接入号 接入号 手机号 业务号码",
    "industry": "所属行业 行业",
    "manager_phone": "客户经理手机号 客户经理电话 经理手机 经理电话",
    "customer_contact": "客户联系人电话 客户联系电话 客户电话 客户联系人",
    "plan_name": "套餐档位名称 套餐名称 套餐 资费计划",
    "monthly_fee": "月费 单卡月费 月租 月ARPU",
    "pool_total_mb": "共享池总流量 共享池总量 流量池总量 池容量 套餐总流量",
    "used_mb": "已用流量 本账期已用流量 使用流量 周期累计用量 周期累计用量MB 周期用量 累计用量",
    "renewal_mode": "续约模式 续费方式 续费模式",
    "expire_date": "预付费套餐到期日 套餐到期日 套餐到期日期 到期日 有效期至",
    "card_status": "卡状态 SIM卡状态 激活状态",
    "issue_date": "发货日期 开卡日 开卡日期 出库日期 添加日期",
    "grace_period_days": "激活宽限期天数 宽限期天数",
    "grace_expire_date": "激活宽限期到期日 宽限期到期日 激活截止日期",
}
REQUIRED = list(ALIASES)[:6]
PII = ["iccid", "msisdn", "customer_name", "manager_phone", "customer_contact"]
ENUM = {
    "billing_mode": {
        "postpaid_pool": "后付费灵活共享 后付费共享 后付费",
        "prepaid_single": "预付费单个链接 预付费单连接 预付费单卡 预付费单个连接",
        "prepaid_pool": "预付费共享 预付费灵活共享",
    },
    "renewal_mode": {"expire_stop": "到期停用 到期停机", "auto_renew": "自动续约 自动续费"},
    "card_status": {
        "active": "已激活 正常",
        "inactive": "未激活 待激活 库存 可测试 可激活 已就绪",
        "suspended": "已停机 停机 已停用 停用 已注销 已退役",
    },
}

SCI_RE = re.compile(r"^\s*\d+(?:\.\d+)?[eE][+-]?\d+\s*$")
PLAN_QUOTA_RE = re.compile(r"(?:^|[_\-\s])(\d+(?:\.\d+)?)\s*(GB|G|MB|M)(?:[_\-\s]|$)", re.I)


def read(file, limit=None):
    data = file.file.read()
    options = dict(dtype=str, keep_default_na=False, nrows=limit)
    if file.filename.lower().endswith(".xlsx"):
        return pd.read_excel(BytesIO(data), engine="openpyxl", **options)
    if not file.filename.lower().endswith(".csv"):
        raise ValueError("仅支持 CSV / XLSX")
    try:
        return pd.read_csv(BytesIO(data), encoding="utf-8-sig", **options)
    except UnicodeDecodeError:
        return pd.read_csv(BytesIO(data), encoding="gb18030", **options)


def norm(s):
    return re.sub(r"[\W_]|mb$|元$|天$", "", re.sub(r"[(（](?:mb|元|天)[)）]", "", s.lower()))


def mapping(columns, custom=None, df=None):
    rank = {}
    lookup = {}
    for k, aliases in ALIASES.items():
        for idx, name in enumerate([k, *aliases.split()]):
            nk = norm(name)
            lookup[nk] = k
            rank[(k, nk)] = idx

    candidates = {}
    for col in columns:
        key = norm(col)
        if not key:
            continue
        target = lookup.get(key)
        score = rank.get((target, key), 99) if target else 99
        if not target:
            best = get_close_matches(key, lookup, n=1, cutoff=0.79)
            if best:
                target = lookup[best[0]]
                score = 50 + rank.get((target, best[0]), 99)
        if target:
            empty_penalty = 1000 if (df is not None and col in df.columns and df[col].astype(str).str.strip().eq("").all()) else 0
            candidates.setdefault(target, []).append((empty_penalty + score, col))

    result = {}
    used_cols = set()
    for target, opts in candidates.items():
        opts.sort(key=lambda x: x[0])
        for _, col in opts:
            if col not in used_cols:
                result[col] = target
                used_cols.add(col)
                break

    for col, key in (custom or {}).items():
        if col in ALIASES and key in columns:
            col, key = key, col
        if col not in columns or (key and key not in ALIASES):
            raise ValueError("映射列无效")
        result = {c: k for c, k in result.items() if c != col and k != key}
        if key:
            result[col] = key
    return result


def _expand_sci(value: str) -> str:
    s = value.strip()
    if not SCI_RE.match(s):
        return s
    try:
        return format(Decimal(s).quantize(Decimal("1")), "f")
    except (InvalidOperation, ValueError):
        return s


def _infer_billing_from_plan(plan: str) -> str:
    u = plan.upper()
    if not u:
        return ""
    if any(tok in u for tok in ("MON-FLEX", "FLEX", "POST", "后付", "灵活共享")):
        return "postpaid_pool"
    if any(tok in u for tok in ("PRE", "预付", "YEAR", "360D", "年包", "IND")):
        return "prepaid_pool" if ("_SP" in u or "共享" in u or "POOL" in u) else "prepaid_single"
    if "_SP" in u or "共享" in u or "POOL" in u:
        return "postpaid_pool"
    return ""


def _parse_plan_quota_mb(plan: str) -> float:
    m = PLAN_QUOTA_RE.search(plan or "")
    if not m:
        return 0.0
    amount = float(m.group(1))
    unit = m.group(2).upper()
    return amount * 1024.0 if unit.startswith("G") else amount


def mask(values, key):
    s = values.fillna("").astype(str)
    if key == "customer_name":
        code = pd.util.hash_pandas_object(s, index=False) % 100000000
        return ("某企业_" + code.astype(str)).where(s.ne(""), "")
    prefix = 6 if key == "iccid" else 3
    return (s.str[:prefix] + "****" + s.str[-4:]).where(s.str.len() > prefix + 4, "****").where(s.ne(""), "")


def preview(raw, fields):
    safe = raw.copy()
    for col in raw:
        key = fields.get(col)
        if key in PII:
            vals = raw[col].map(_expand_sci) if key == "iccid" else raw[col]
            safe[col] = mask(vals, key)
        elif key not in (
            "billing_mode",
            "renewal_mode",
            "card_status",
            "expire_date",
            "grace_expire_date",
            "issue_date",
            "monthly_fee",
            "used_mb",
            "pool_total_mb",
            "plan_name",
        ):
            safe[col] = "****"
    return safe.to_dict("records")


def clean(raw, custom=None):
    fields = mapping(raw.columns, custom, raw)
    raw_cols = set(raw.columns)
    is_unicom_jasper = bool({"ICCID", "资费计划", "周期累计用量(MB)"} & raw_cols and "资费计划" in raw_cols)
    if len(fields) != len(set(fields.values())):
        raise ValueError("多个表头映射至同一列，请调整映射")

    mapped_targets = set(fields.values())
    # Allow native Unicom Jasper exports (which omit customer_name / account_manager / billing_mode)
    # as long as ICCID + at least one account identifier + plan_name are present.
    if is_unicom_jasper and "iccid" in mapped_targets and ({"account_id", "customer_id"} & mapped_targets):
        missing = set()
    else:
        missing = set(REQUIRED) - mapped_targets
    if missing:
        raise ValueError("缺少必填列 " + ", ".join(sorted(missing)))

    f = raw[list(fields)].rename(columns=fields).reindex(columns=ALIASES, fill_value="")
    for key in f:
        f[key] = f[key].fillna("").astype(str).str.strip()

    # Detect & repair Excel scientific-notation ICCIDs before masking.
    sci_mask = f["iccid"].str.match(SCI_RE)
    sci_count = int(sci_mask.sum())
    if sci_count:
        f.loc[sci_mask, "iccid"] = f.loc[sci_mask, "iccid"].map(_expand_sci)

    # Smart defaults for native Unicom Jasper exports missing CRM columns.
    if f["account_id"].eq("").all() and f["customer_id"].ne("").any():
        f["account_id"] = f["customer_id"]
    if f["customer_id"].eq("").all() and f["account_id"].ne("").any():
        f["customer_id"] = f["account_id"]
    if f["customer_name"].eq("").all():
        f["customer_name"] = f["customer_id"].where(f["customer_id"].ne(""), f["account_id"])
    if f["account_manager"].eq("").all():
        f["account_manager"] = "待分配客户经理(联通平台导入)"

    inferred_plans = []
    if f["billing_mode"].eq("").any() and f["plan_name"].ne("").any():
        inferred = f["plan_name"].map(_infer_billing_from_plan)
        f["billing_mode"] = f["billing_mode"].where(f["billing_mode"].ne(""), inferred)

    valid = f[REQUIRED].ne("").all(axis=1)
    for key, choices in ENUM.items():
        aliases = {name: value for value, names in choices.items() for name in names.split()}
        f[key] = f[key].str.lower().replace(aliases).replace("", next(iter(choices)))
        valid &= f[key].isin(choices)

    has_usage = f.used_mb.ne("")
    for key in ("monthly_fee", "pool_total_mb", "used_mb", "grace_period_days"):
        x = pd.to_numeric(f[key].str.replace(",", ""), errors="coerce")
        valid &= f[key].eq("") | (np.isfinite(x) & x.ge(0))
        if key == "grace_period_days":
            valid &= x.isna() | (x.between(1, 36500) & (x % 1 == 0))
        else:
            x = x.fillna(0)
        f[key] = x

    # Auto-derive shared pool capacity from Jasper plan_name (e.g. *_MON-FLEX_1M_SP => active_cards * 1MB)
    # when pool_total_mb is not explicitly provided.
    need_pool = f.billing_mode.eq("postpaid_pool") & f.pool_total_mb.le(0) & f.plan_name.ne("")
    if need_pool.any():
        per_card_mb = f.plan_name.map(_parse_plan_quota_mb)
        active_cnt = f.card_status.eq("active").groupby(f.account_id).transform("sum").clip(lower=1)
        derived_pool = per_card_mb * active_cnt
        f.loc[need_pool & derived_pool.gt(0), "pool_total_mb"] = derived_pool[need_pool & derived_pool.gt(0)]
        for acct, grp in f[need_pool & derived_pool.gt(0)].groupby("account_id"):
            plan_sample = grp["plan_name"].iloc[0]
            quota_each = _parse_plan_quota_mb(plan_sample)
            inferred_plans.append(
                f"{plan_sample} → 推算共享池 {grp['pool_total_mb'].iloc[0]:.0f}MB ({int(grp['card_status'].eq('active').sum())}张活跃卡×{quota_each:g}MB)"
            )

    for key in ("issue_date", "expire_date", "grace_expire_date"):
        dt = pd.to_datetime(f[key], format="mixed", errors="coerce")
        valid &= f[key].eq("") | dt.notna()
        f[key] = dt.dt.strftime("%Y-%m-%d").fillna("")

    post = f.billing_mode.eq("postpaid_pool")
    valid &= ~post | (f.pool_total_mb.gt(0) & has_usage)
    valid &= post | f.expire_date.ne("") | f.renewal_mode.eq("auto_renew") | f.card_status.ne("active")
    valid &= f.card_status.ne("inactive") | f.grace_expire_date.ne("") | f.issue_date.ne("")
    f = f[valid].drop_duplicates("iccid", keep="last").copy()
    if f.empty:
        raise ValueError("没有符合要求的有效卡记录")
    if (f.groupby("account_id")[["customer_id", "account_manager"]].nunique() > 1).any().any():
        raise ValueError("同一计费账户归属不一致")

    f["industry"] = f.industry.replace("", "通用物联网")
    active_cards = f[f.card_status.eq("active")]
    zero_usage_active = int(active_cards.used_mb.le(0).sum())
    silent_ratio_pct = round(zero_usage_active / max(1, len(active_cards)) * 100, 1)

    count = int(f[PII].ne("").sum().sum())
    for key in PII:
        f[key] = mask(f[key], key)
    f["customer_name"] = f.industry + f.customer_name
    return f.reset_index(drop=True), dict(
        total_rows=len(raw),
        valid_rows=len(f),
        invalid_rows=int((~valid).sum()),
        duplicate_rows=int(valid.sum()) - len(f),
        masked_fields_count=count,
        detected_format="中国联通物联网平台(Jasper原版导出)" if is_unicom_jasper else "标准风控模板",
        sci_notation_iccid_count=sci_count,
        zero_usage_active_cards=zero_usage_active,
        silent_ratio_pct=silent_ratio_pct,
        inferred_plans=inferred_plans[:5],
    )


def clean_contacts(raw):
    """Clean secondary CRM account-manager mapping table for dual-table merge."""
    fields = mapping(raw.columns, df=raw)
    targets = set(fields.values())
    if not ({"account_id", "customer_id"} & targets):
        raise ValueError("归属表缺少账户号/运营商账户ID或客户编码列")
    if "account_manager" not in targets:
        raise ValueError("归属表缺少客户经理列")
    keep = ["account_id", "customer_id", "account_manager", "manager_phone", "customer_contact", "industry", "customer_name"]
    f = raw[list(fields)].rename(columns=fields).reindex(columns=keep, fill_value="")
    for col in keep:
        f[col] = f[col].fillna("").astype(str).str.strip()
    f = f[f["account_manager"].ne("") & (f["account_id"].ne("") | f["customer_id"].ne(""))].copy()
    if f.empty:
        raise ValueError("归属表没有有效的客户经理映射记录")
    masked_count = 0
    for col in ("manager_phone", "customer_contact", "customer_name"):
        non_empty = int(f[col].ne("").sum())
        if non_empty:
            masked_count += non_empty
            f[col] = mask(f[col], col)
    return f.reset_index(drop=True), masked_count

