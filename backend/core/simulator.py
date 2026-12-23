"""Generate masked demo cards. Pool consumption is normalized per account."""
import numpy as np
import pandas as pd

MANAGERS = ["张伟(郑州东区)", "李娜(航空港区)", "王强(高新区)", "赵敏(金水区)"]
INDUSTRIES = ["冷链物流", "车联网", "智慧表计", "安防监控", "工业网关", "共享设备"]


def labels(values, indices):
    # Share repeated strings instead of allocating fixed-width Unicode per card.
    return np.asarray(values, dtype=object)[indices]


def simulate(card_count=50000, ref_date="2026-07-25", seed=42):
    rng = np.random.default_rng(seed)
    n = card_count
    ref = pd.Timestamp(ref_date)
    # One small high-concentration pool, one large pool and two prepaid
    # accounts per block. A final partial block stays in its own accounts.
    i = np.arange(n)
    pos = i % 1000
    kind = np.searchsorted([40, 400, 700], pos, side="right")
    acc = i // 1000 * 4 + kind
    m = acc[-1] + 1
    customer = np.arange(m) * 3 // 4
    industry = labels(INDUSTRIES, customer % 6)
    active_stock = (kind == 3) & (pos < 700 + np.take([80, 165, 240], (i // 1000) % 3))
    weights = rng.lognormal(0, .24, n)
    hot = (kind == 0) & (pos < 2 + (i // 1000) % 3)
    weights[hot] = rng.uniform(10, 13, hot.sum())
    capacity = np.bincount(acc) * rng.choice([1024, 2048, 5120], m)
    levels = np.linspace(.85, 1.08, m)
    rng.shuffle(levels)
    levels[0:12:4] = [1.075, .987, .96]
    levels[1] = .91
    used = weights * (capacity * levels / np.bincount(acc, weights))[acc]
    auto = (kind >= 2) & (rng.random(n) < .39)
    # Different accounts have different leading reminder stages.
    days = rng.integers(16, 61, n)
    early = rng.random(n) < .54
    days[early] = rng.integers(4, 16, early.sum())
    urgent = early & (kind == 2) & (rng.random(n) < .55)
    days[urgent] = rng.integers(1, 4, urgent.sum())
    expiry = ref + pd.to_timedelta(days, unit="D")
    start = ref + pd.offsets.MonthBegin(1)
    grace = start + pd.to_timedelta(rng.integers(0, 28, n), unit="D")
    grace = grace.where(i % 4 != 0, grace + pd.DateOffset(months=1))
    suffix = i % 10000
    def masked(prefix):
        return labels([f"{prefix}{x:04}" for x in range(min(n, 10000))], suffix)

    def calendar(values, include):
        unique, inverse = np.unique(values.values.astype("datetime64[D]"), return_inverse=True)
        result = unique.astype(str).astype(object)[inverse]
        result[~include] = ""
        return result

    return pd.DataFrame(dict(
        iccid=masked("898601****"), msisdn=masked("186****"),
        customer_id=labels([f"CUST_{x:04}" for x in customer], acc),
        customer_name=labels([f"郑州某{ind}企业_{x:03}" for x, ind in zip(customer, industry)], acc),
        industry=industry[acc], account_id=labels([f"ACC_{x:04}" for x in range(m)], acc),
        account_manager=labels(MANAGERS, customer[acc] % 4),
        manager_phone="186****6701", customer_contact="156****9072",
        billing_mode=labels(["postpaid_pool", "postpaid_pool", "prepaid_single", "prepaid_pool"], kind),
        plan_name=labels(["专线共享", "企业共享", "单连接年包", "行业共享年包"], kind),
        monthly_fee=rng.choice([5., 9., 15., 29., 59.], n),
        pool_total_mb=np.where(kind < 2, capacity[acc], 0), used_mb=used.round(4),
        renewal_mode=labels(["expire_stop", "auto_renew"], auto.astype(int)),
        expire_date=calendar(expiry, kind >= 2),
        card_status=labels(["active", "inactive"], active_stock.astype(int)),
        issue_date=calendar(grace - pd.Timedelta(days=360), active_stock),
        grace_period_days=360,
        grace_expire_date=calendar(grace, active_stock & (i % 3 != 0)),
    ))

