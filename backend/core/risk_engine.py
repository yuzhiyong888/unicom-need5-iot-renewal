"""Deterministic scan. Only iterate over account aggregates and capped samples."""
from datetime import datetime
from hashlib import sha256

import numpy as np
import pandas as pd

from ..schemas import Rules

POST, PRE, GRACE = "postpaid_overage", "prepaid_expire", "grace_expire"
LABEL = {POST: "后付费共享池超套", PRE: "预付费到期停用", GRACE: "激活宽限期到期"}
SAMPLE = ["iccid", "msisdn", "plan_name", "used_mb", "monthly_fee", "renewal_mode",
          "expire_date", "card_status", "grace_expire_date", "is_anomaly", "anomaly_ratio"]
PROFILE = ["customer_id", "customer_name", "industry", "account_id", "account_manager"]


def scan(cards, ref_date="2026-07-25", rules=None):
    r = rules or Rules()
    ref = pd.Timestamp(ref_date)
    now = datetime.now().isoformat(" ", "seconds")
    f = cards.reset_index(drop=True) if not cards.index.is_unique else cards.copy(deep=False)
    f["used_mb"] = pd.to_numeric(f.used_mb, errors="coerce")
    expiry = pd.to_datetime(f.expire_date, errors="coerce")
    inactive = f.card_status.eq("inactive")
    grace = pd.to_datetime(f.grace_expire_date, errors="coerce")
    derive = inactive & grace.isna()
    if derive.any():
        days = f.loc[derive, "grace_period_days"].fillna(r.grace_default_days)
        dates = pd.to_datetime(f.loc[derive, "issue_date"], errors="coerce") + pd.to_timedelta(days, unit="D")
        grace.loc[derive] = dates
        f["grace_expire_date"] = f.grace_expire_date.mask(derive, dates.dt.strftime("%Y-%m-%d")).fillna("")
        derive &= grace.notna()
    f["derived"] = derive
    f["is_anomaly"] = False
    f["anomaly_ratio"] = 0.
    f["card_share_pct"] = 0.
    f["active"] = f.card_status.eq("active")
    post = f.billing_mode.eq("postpaid_pool")
    pre = f.billing_mode.isin(["prepaid_single", "prepaid_pool"]) & f.card_status.ne("suspended")
    skip = pre & f.renewal_mode.eq("auto_renew")
    skipped_by_account = f.loc[skip, "account_id"].value_counts().to_dict()
    pre &= f.renewal_mode.eq("expire_stop")
    left = (expiry - ref).dt.days
    month = ref.to_period("M")
    target = month + r.grace_advance_months
    grace_month = grace.dt.to_period("M")
    grace_left = (grace - ref).dt.days
    expiry_month = expiry.dt.to_period("M")
    buckets = {}
    for name, a, b in [("7天内", 0, 7), ("8-15天", 8, 15), ("16-30天", 16, 30),
                       ("31-60天", 31, 60), ("61-90天", 61, 90)]:
        buckets[name] = (pre & left.between(a, b), inactive & grace_left.between(a, b))
    for offset, label in [(1, "下月"), (2, "次月")]:
        ym = month + offset
        buckets[f"{label}({ym.month}月)"] = (pre & expiry_month.eq(ym), inactive & grace_month.eq(ym))

    stats = {}
    for manager, idx in f.groupby("account_manager").indices.items():
        stats[manager] = dict(cards=len(idx), skipped=int(skip.to_numpy()[idx].sum()),
            timeline={k: [int(x.to_numpy()[idx].sum()) for x in pair] for k, pair in buckets.items()})
    profiles = f[PROFILE].drop_duplicates("account_id").set_index("account_id", drop=False)
    profile_map = profiles.to_dict("index")
    f["zero_active"] = f["active"] & f["used_mb"].le(0)
    f["known_active"] = f.active & f.used_mb.notna()
    totals = f.groupby("account_id").agg(
        used=("used_mb", "sum"),
        active=("active", "sum"),
        known_active=("known_active", "sum"),
        monthly=("monthly_fee", "sum"),
        total_cards=("account_id", "size"),
        zero_active=("zero_active", "sum"),
    )
    account_summary = {
        r.Index: dict(
            total_cards=int(r.total_cards),
            active_cards=int(r.active), known_active=int(r.known_active),
            zero_active=int(r.zero_active),
            usage_mb=round(float(r.used), 4), monthly_fee=round(float(r.monthly), 2),
        )
        for r in totals.itertuples()
    }
    alerts, details = [], {}

    def collect(part, risk, order, limit):
        if part.empty:
            return
        group = part.groupby("account_id", sort=False)
        agg = group.agg(derived=("derived", "sum"), count_cards=("account_id", "size"), fee=("monthly_fee", "sum"),
                        used=("used_mb", "sum"), pool=("pool_total_mb", "max"),
                        anomalies=("is_anomaly", "sum"), max_share=("card_share_pct", "max"), earliest=(order, "min"))
        if risk == POST:
            agg = agg[agg.pool.gt(0)].copy()
            agg["pct"] = agg.used / agg.pool * 100
            # Keep accounts hitting >= min(85, threshold) OR having extreme single-card dominance (>=50% share)
            agg = agg[(agg.pct >= min(85, r.postpaid_threshold_pct)) | ((agg.anomalies > 0) & (agg.max_share >= 50.0))]
        if agg.empty:
            return
        # Sort only the ordering column, then gather bounded samples.
        ordered = part.loc[part.account_id.isin(agg.index), order].sort_values(ascending=risk != POST)
        idx = part.account_id.loc[ordered.index]
        sample = part.loc[idx.groupby(idx, sort=False).head(limit).index]
        sample = sample[["account_id", *SAMPLE]].rename(columns={"iccid": "iccid_masked", "msisdn": "msisdn_masked"})
        sample["used_mb"] = sample.used_mb.astype(object).where(sample.used_mb.notna(), None)
        samples = {}
        for record in sample.to_dict("records"):
            samples.setdefault(record.pop("account_id"), []).append(record)
        for row in agg.itertuples():
            account = row.Index
            profile = profile_map[account]
            count = row.count_cards
            value = round(row.fee * 12, 2)
            unit = "张"
            metric = count
            if risk == POST:
                cycle = str(month)
                metric, unit = round(row.pct, 2), "%"
                if row.pct < r.postpaid_threshold_pct <= metric or row.pct < 100 <= metric:
                    metric = np.floor(row.pct * 100) / 100
                over = max(0., (row.used + row.used / 24 - row.pool) / 1024)
                value = round(over * r.overage_price_per_gb, 2)
                severity = "critical" if row.pct >= 100 else "high" if row.pct >= r.postpaid_threshold_pct else "medium"
                if severity != "medium":
                    tag = f"{r.run_day}日已达{metric:g}%"
                elif metric < min(85, r.postpaid_threshold_pct) and row.anomalies > 0:
                    tag = f"单卡异常跑流观察({row.max_share:.1f}%)"
                else:
                    tag = "共享池观察区"
                info = dict(pool_total_gb=row.pool / 1024, used_gb=row.used / 1024,
                            projected_overage_gb=round(over, 6), est_overage_cost=value, usage_pct=metric)
                tags = [f"共享池已用{metric:g}%", f"预计{r.billing_day}日前超套{over:.2f}GB", f"检出{row.anomalies}张异常高耗单卡"]
                score = min(100., max(metric, 72.0 if (row.anomalies > 0 and row.max_share >= 50.0) else metric))
            elif risk == PRE:
                cycle = row.earliest
                metric, unit = (pd.Timestamp(cycle) - ref).days, "天"
                second = metric <= r.prepaid_second_days
                severity = "critical" if second else "high" if metric <= r.prepaid_first_days else "medium"
                tag = (f"T-{r.prepaid_second_days}二次临期提醒" if second else
                       f"T-{r.prepaid_first_days}首次提前提醒" if severity == "high" else "30天观察区")
                info = dict(earliest_expire_date=cycle, days_left=metric, min_days_left=metric, annual_revenue=value,
                            auto_renew_excluded=skipped_by_account.get(account, 0))
                tags = [tag, f"{count}张到期停用", f"最早到期 {cycle}"]
                score = max(0, 100 - metric * 2)
            else:
                cycle = str(target)
                severity = "critical" if count >= 100 or value >= 50000 else "high"
                tag = f"{target}宽限期到期"
                info = dict(target_ym=cycle, target_month=cycle, derived_count=row.derived,
                            direct_field_count=count - row.derived, earliest_expire_date=row.earliest, annual_revenue=value)
                tags = [tag, f"{count}张待激活", f"最早到期 {row.earliest}"]
                score = min(100, 75 + count / 5)
            key = "|".join([profile["customer_id"], account, cycle, risk])
            aid = "ALT-" + risk[:4].upper() + "-" + sha256(key.encode()).hexdigest()[:20]
            cards_top = samples[account]
            alerts.append(dict(**profile, alert_id=aid, risk_type=risk, severity=severity,
                stage_tag=tag, card_count=count, metric_primary=metric, metric_unit=unit,
                at_risk_revenue=value, risk_score=score, priority_score=round(.8 * score + min(20, value / 2500), 2),
                reason_tags=tags, status="pending", anomaly_card_count=row.anomalies,
                anomaly_cards=[x for x in cards_top if x["is_anomaly"]], metric_detail=info, updated_at=now))
            details[aid] = dict(sample_cards=cards_top, used_gb=float(totals.at[account, "used"]) / 1024,
                                active_cards=int(totals.at[account, "active"]))

    f = f[["account_id", "pool_total_mb", "derived", "card_share_pct", "active", *SAMPLE]]
    p = f.loc[post].copy(deep=False)
    active = p.used_mb.where(p.active).groupby(p.account_id, sort=False).mean()
    avg = p.account_id.map(active)
    grouped = p.groupby("account_id", sort=False).used_mb
    share = p.used_mb * 100 / grouped.transform("sum")
    ratio = p.used_mb / avg.where(avg > 0)
    p["anomaly_ratio"] = ratio.fillna(0).round(2)
    p["card_share_pct"] = share.fillna(0).round(2)
    top = grouped.rank(method="first", ascending=False) <= 5
    p["is_anomaly"] = p.active & top & ratio.ge(r.single_card_anomaly_mult) & share.ge(r.single_card_anomaly_share_pct)
    collect(p, POST, "used_mb", 10)
    # Group urgent cards together, using earliest expiry to determine stage.
    collect(f[pre & left.between(0, r.prepaid_first_days)], PRE, "expire_date", 15)
    collect(f[pre & left.gt(r.prepaid_first_days) & left.le(30)], PRE, "expire_date", 15)
    collect(f[inactive & grace_month.eq(target)], GRACE, "grace_expire_date", 15)
    return dict(ref_date=str(ref.date()), stats=stats, profiles=list(profile_map.values()),
                account_summary=account_summary, alerts=alerts, details=details, derived_count=int(derive.sum()))


def customer_profiles(snapshot, manager="", search=""):
    """Aggregate 360-degree renewal health portraits per customer across all 3 risk lines."""
    summary = snapshot.get("account_summary", {})
    by_cust = {}
    for p in snapshot.get("profiles", []):
        if manager and manager != "all" and p["account_manager"] != manager:
            continue
        cid = p["customer_id"]
        acct = p["account_id"]
        acc_stat = summary.get(acct, {})
        rec = by_cust.setdefault(
            cid,
            dict(
                customer_id=cid,
                customer_name=p["customer_name"],
                industry=p["industry"],
                account_manager=p["account_manager"],
                account_ids=[],
                total_cards=0,
                active_cards=0,
                zero_active=0,
                postpaid_alerts=0,
                prepaid_alerts=0,
                grace_alerts=0,
                resolved_alerts=0,
                at_risk_revenue=0.0,
                max_risk_score=0.0,
                top_alert_id="",
                top_alert_stage="",
                _top_priority=-1.0,
            ),
        )
        rec["account_ids"].append(acct)
        rec["total_cards"] += int(acc_stat.get("total_cards", 0))
        rec["active_cards"] += int(acc_stat.get("known_active", acc_stat.get("active_cards", 0)))
        rec["zero_active"] += int(acc_stat.get("zero_active", 0))

    for a in snapshot.get("alerts", []):
        cid = a["customer_id"]
        if cid not in by_cust or a["account_id"] not in by_cust[cid]["account_ids"] or a["severity"] == "medium":
            continue
        rec = by_cust[cid]
        if a["status"] == "resolved":
            rec["resolved_alerts"] += 1
            continue
        if a["risk_type"] == POST:
            rec["postpaid_alerts"] += 1
        elif a["risk_type"] == PRE:
            rec["prepaid_alerts"] += 1
        elif a["risk_type"] == GRACE:
            rec["grace_alerts"] += 1
        rec["at_risk_revenue"] = round(rec["at_risk_revenue"] + float(a["at_risk_revenue"]), 2)
        rec["max_risk_score"] = max(rec["max_risk_score"], float(a["risk_score"]))
        if float(a["priority_score"]) > rec["_top_priority"]:
            rec["_top_priority"] = float(a["priority_score"])
            rec["top_alert_id"] = a["alert_id"]
            rec["top_alert_stage"] = a["stage_tag"]
    rows = []
    q = (search or "").strip().lower()
    for rec in by_cust.values():
        if q and not any(q in str(value).lower() for value in (
            rec["customer_id"], rec["customer_name"], rec["industry"], rec["account_manager"], *rec["account_ids"]
        )):
            continue
        silent_pct = round(rec["zero_active"] / max(1, rec["active_cards"]) * 100, 1) if rec["active_cards"] else 0.0
        total_active = rec["postpaid_alerts"] + rec["prepaid_alerts"] + rec["grace_alerts"]
        line_hits = int(rec["postpaid_alerts"] > 0) + int(rec["prepaid_alerts"] > 0) + int(rec["grace_alerts"] > 0)
        penalty = rec["max_risk_score"] * 0.55 + line_hits * 12 + (10 if silent_pct >= 60 else silent_pct * 0.1)
        health = round(max(8.0, min(100.0, 100.0 - penalty)), 1) if total_active > 0 else round(max(65.0, 100.0 - silent_pct * 0.25), 1)
        level = "critical" if health < 40 else "high" if health < 62 else "medium" if health < 80 else "healthy"
        rows.append(
            dict(
                customer_id=rec["customer_id"],
                customer_name=rec["customer_name"],
                industry=rec["industry"],
                account_manager=rec["account_manager"],
                account_count=len(rec["account_ids"]),
                total_cards=rec["total_cards"],
                silent_ratio_pct=silent_pct,
                postpaid_alerts=rec["postpaid_alerts"],
                prepaid_alerts=rec["prepaid_alerts"],
                grace_alerts=rec["grace_alerts"],
                total_active_alerts=total_active,
                resolved_alerts=rec["resolved_alerts"],
                at_risk_revenue=rec["at_risk_revenue"],
                health_score=health,
                health_level=level,
                top_alert_id=rec["top_alert_id"],
                top_alert_stage=rec["top_alert_stage"],
            )
        )
    rows.sort(key=lambda r: (r["total_active_alerts"] == 0, r["health_score"], -r["at_risk_revenue"]))
    return rows


def overview(snapshot, rules, manager=""):
    ref = pd.Timestamp(snapshot["ref_date"])
    stats = snapshot["stats"]
    selected = set(stats) if manager in ("", "all") else {manager} & set(stats)
    profiles = [p for p in snapshot["profiles"] if p["account_manager"] in selected]
    alerts = [a for a in snapshot["alerts"] if a["account_manager"] in selected and a["severity"] != "medium"]
    active = [a for a in alerts if a["status"] != "resolved"]
    distribution = []
    for risk, label in LABEL.items():
        subset = [a for a in active if a["risk_type"] == risk]
        distribution.append(dict(risk_type=risk, label=label, alert_count=len(subset),
            card_count=sum(a["card_count"] for a in subset),
            at_risk_revenue=round(sum(a["at_risk_revenue"] for a in subset), 2)))
    post, pre, grace = distribution
    revenue = round(sum(x["at_risk_revenue"] for x in distribution), 2)
    kpi = dict(total_cards=sum(stats[m]["cards"] for m in selected), total_accounts=len(profiles),
        total_customers=len({p["customer_id"] for p in profiles}),
        postpaid_high_risk_accounts=post["alert_count"], postpaid_est_overage_cost=post["at_risk_revenue"],
        prepaid_expiring_cards=pre["card_count"], prepaid_expiring_accounts=pre["alert_count"],
        prepaid_auto_renew_skipped=sum(stats[m]["skipped"] for m in selected),
        grace_expiring_cards=grace["card_count"], grace_expiring_accounts=grace["alert_count"],
        total_at_risk_revenue=revenue, estimated_saved_revenue=round(revenue * rules.recovery_rate_pct / 100, 2),
        resolved_alerts=len(alerts) - len(active), pending_alerts=sum(a["status"] == "pending" for a in active))
    timeline = []
    for bucket in next(iter(stats.values()))["timeline"]:
        pair = [sum(stats[m]["timeline"][bucket][j] for m in selected) for j in range(2)]
        timeline.append(dict(bucket=bucket, prepaid_cards=pair[0], grace_cards=pair[1]))
    fields = "alert_id customer_name account_id risk_type risk_score metric_primary at_risk_revenue card_count severity stage_tag".split()
    clock = datetime.now()
    base = ref.replace(hour=clock.hour, minute=clock.minute)
    bill = ref.replace(day=min(rules.billing_day, ref.days_in_month))
    if bill <= base:
        bill = ref + pd.offsets.MonthBegin(1)
        bill = bill.replace(day=min(rules.billing_day, bill.days_in_month))
    return dict(ref_date=str(ref.date()), billing_countdown_hours=round((bill - base).total_seconds() / 3600, 2),
                last_scan_ms=snapshot.get("calc_ms", 0), kpi=kpi, risk_distribution=distribution,
                matrix_points=[{k: a[k] for k in fields} for a in active], expiry_timeline=timeline,
                managers=sorted(stats))
