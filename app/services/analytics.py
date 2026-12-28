"""ROI, consistency, category breakdown, heatmap, and smart alert analytics."""

from __future__ import annotations

import calendar
import math
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CheckIn, MembershipPlan, User
from app.schemas import (
    ALL_CATEGORIES,
    AnalyticsSummary,
    CategoryBreakdownItem,
    HeatmapDayItem,
    MapLocationSummary,
    MembershipROISummary,
    MembershipRoiOut,
    MonthlyTrendItem,
    OverallStatsSummary,
    SmartAlertItem,
    UnpinnedLocationSummary,
    WorkoutCategory,
    get_user_zoneinfo,
)
from app.services.membership import ensure_initial_membership, get_or_create_membership

THAI_CATEGORY_LABELS: dict[str, str] = {
    "weight_training": "เวทเทรนนิ่ง",
    "running": "วิ่ง",
    "cardio": "คาร์ดิโอ / HIIT",
    "class": "คลาส / โยคะ",
    "swimming": "ว่ายน้ำ",
    "climbing": "ปีนผา",
    "outdoor_sport": "กีฬากลางแจ้ง",
}

THAI_VENUE_LABELS: dict[str, str] = {
    "gym": "ในยิม",
    "non_gym": "นอกยิม",
}


def _shift_month(year: int, month: int, offset: int) -> tuple[int, int]:
    total = (year * 12 + (month - 1)) + offset
    return total // 12, (total % 12) + 1


def _month_end_date(year: int, month: int) -> date:
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, last_day)


def _week_start_monday(target_date: date) -> date:
    return target_date - timedelta(days=target_date.weekday())


def _is_week_covered_by_rest_mode(
    week_start: date,
    today: date,
    rest_mode_until: date | None,
) -> bool:
    if rest_mode_until is None:
        return False
    week_end = week_start + timedelta(days=6)
    # Rest mode protects the week containing rest_mode_until and the active week if rest_mode_until >= today
    if week_start <= rest_mode_until <= week_end:
        return True
    if rest_mode_until >= today and week_start <= today <= week_end:
        return True
    return False


def _compute_weekly_streak(
    checkins: list[CheckIn],
    today: date,
    weekly_goal_days: int,
    rest_mode_until: date | None,
) -> int:
    if not checkins:
        return 0

    counts_by_week: dict[date, int] = defaultdict(int)
    earliest_week: date | None = None
    for item in checkins:
        if item.checkin_date > today:
            continue
        w_start = _week_start_monday(item.checkin_date)
        counts_by_week[w_start] += 1
        if earliest_week is None or w_start < earliest_week:
            earliest_week = w_start

    if earliest_week is None:
        return 0

    current_week_start = _week_start_monday(today)
    streak = 0

    # If the current week already meets the goal, count it; otherwise begin from last week
    # so users don't lose an active streak early in the current week.
    if counts_by_week.get(current_week_start, 0) >= weekly_goal_days:
        streak += 1
        cursor = current_week_start - timedelta(days=7)
    else:
        cursor = current_week_start - timedelta(days=7)

    # Guard against excessive iteration (max 10 years back)
    floor_week = max(earliest_week, current_week_start - timedelta(weeks=520))
    while cursor >= floor_week:
        week_count = counts_by_week.get(cursor, 0)
        if week_count >= weekly_goal_days:
            streak += 1
        elif _is_week_covered_by_rest_mode(cursor, today, rest_mode_until):
            # Rest mode preserves streak without incrementing it
            pass
        else:
            break
        cursor -= timedelta(days=7)

    return streak


def _compute_roi_metrics(
    *,
    raw_total_cost: float,
    start_date: date,
    end_date: date,
    target_cost_per_visit: float | None,
    period_checkins: list[CheckIn],
    today: date,
) -> dict[str, Any]:
    """Compute core ROI metrics for a single membership period."""
    gym_visits_in_period = len(period_checkins)
    total_cost = round(float(raw_total_cost), 2)

    current_cost_per_visit: float | None = (
        round(total_cost / gym_visits_in_period, 2) if gym_visits_in_period > 0 else None
    )
    next_visit_cost_per_visit: float = (
        round(total_cost / (gym_visits_in_period + 1), 2) if total_cost > 0 else 0.0
    )
    savings_on_next_visit: float | None = (
        round(current_cost_per_visit - next_visit_cost_per_visit, 2)
        if current_cost_per_visit is not None
        else None
    )

    target_visits_needed: int | None = None
    if target_cost_per_visit is not None and target_cost_per_visit > 0 and total_cost > 0:
        target_visits_needed = math.ceil(total_cost / target_cost_per_visit)

    visits_remaining_to_target: int | None = (
        max(0, target_visits_needed - gym_visits_in_period)
        if target_visits_needed is not None
        else None
    )

    days_total = max(1, (end_date - start_date).days + 1)
    if today < start_date:
        days_elapsed = 0
    elif today > end_date:
        days_elapsed = days_total
    else:
        days_elapsed = (today - start_date).days + 1
    days_remaining = max(0, days_total - days_elapsed)

    time_progress_pct = round((days_elapsed / days_total) * 100.0, 1)
    visit_progress_pct: float | None = (
        round((gym_visits_in_period / target_visits_needed) * 100.0, 1)
        if target_visits_needed and target_visits_needed > 0
        else None
    )

    projected_annual_visits: float | None = None
    projected_cost_per_visit: float | None = None
    if days_elapsed >= 1 and gym_visits_in_period >= 1:
        projected_annual_visits = round((gym_visits_in_period / days_elapsed) * days_total, 1)
        if projected_annual_visits > 0:
            projected_cost_per_visit = round(total_cost / projected_annual_visits, 2)

    required_weekly_gym_pace: float | None = None
    if visits_remaining_to_target is not None:
        if visits_remaining_to_target == 0:
            required_weekly_gym_pace = 0.0
        elif days_remaining > 0:
            remaining_weeks = max(days_remaining / 7.0, 1.0)
            required_weekly_gym_pace = round(visits_remaining_to_target / remaining_weeks, 2)

    return {
        "total_cost": total_cost,
        "gym_visits_in_period": gym_visits_in_period,
        "current_cost_per_visit": current_cost_per_visit,
        "next_visit_cost_per_visit": next_visit_cost_per_visit,
        "savings_on_next_visit": savings_on_next_visit,
        "target_visits_needed": target_visits_needed,
        "visits_remaining_to_target": visits_remaining_to_target,
        "days_total": days_total,
        "days_elapsed": days_elapsed,
        "days_remaining": days_remaining,
        "time_progress_pct": time_progress_pct,
        "visit_progress_pct": visit_progress_pct,
        "projected_annual_visits": projected_annual_visits,
        "projected_cost_per_visit": projected_cost_per_visit,
        "required_weekly_gym_pace": required_weekly_gym_pace,
    }


def _build_smart_alerts(
    plan: MembershipPlan,
    today: date,
    today_checkins: list[CheckIn],
    roi: MembershipROISummary,
    memberships_roi: list[MembershipRoiOut],
    primary_membership_id: str | None,
    overall: OverallStatsSummary,
) -> list[SmartAlertItem]:
    alerts: list[SmartAlertItem] = []

    # 1. Today's planned sessions not yet completed
    if not overall.is_rest_mode_active:
        today_weekday = today.weekday()
        completed_pairs = {(c.venue_type, c.category) for c in today_checkins}
        for session in plan.planned_sessions or []:
            if session.get("weekday") != today_weekday:
                continue
            venue_type = session.get("venue_type", "gym")
            category = session.get("category", "weight_training")
            if (venue_type, category) in completed_pairs:
                continue

            session_id = str(session.get("id", f"{today_weekday}-{category}"))
            time_str = str(session.get("time", ""))
            location = session.get("location")
            venue_label = THAI_VENUE_LABELS.get(venue_type, venue_type)
            cat_label = THAI_CATEGORY_LABELS.get(category, category)
            loc_suffix = f" ที่ {location}" if location else ""
            time_suffix = f" เวลา {time_str} น." if time_str else ""

            alerts.append(
                SmartAlertItem(
                    id=f"planned-{session_id}",
                    type="planned_session_today",
                    severity="info",
                    title=f"แผนวันนี้: {cat_label}{time_suffix}",
                    message=(
                        f"คุณมีนัดออกกำลังกาย ({venue_label}) {cat_label}"
                        f"{time_suffix}{loc_suffix} อย่าลืมเช็คอินเมื่อเสร็จแล้วนะ!"
                    ),
                )
            )

    # 2. Weekly catch-up alert (Thu=3 .. Sun=6)
    if (
        not overall.is_rest_mode_active
        and today.weekday() >= 3
        and overall.this_week_total < plan.weekly_goal_days
    ):
        remaining = plan.weekly_goal_days - overall.this_week_total
        days_left = 7 - today.weekday()
        alerts.append(
            SmartAlertItem(
                id="weekly-catchup",
                type="weekly_catchup",
                severity="warning",
                title=f"อีก {remaining} ครั้งจะครบเป้าหมายสัปดาห์นี้",
                message=(
                    f"สัปดาห์นี้คุณออกกำลังกายไปแล้ว {overall.this_week_total}/{plan.weekly_goal_days} ครั้ง "
                    f"เหลือเวลาอีก {days_left} วัน มาเก็บให้ครบเพื่อรักษาสตรีคกัน!"
                ),
            )
        )

    # 3. Inactivity alert
    if (
        not overall.is_rest_mode_active
        and overall.days_since_last_workout is not None
        and overall.days_since_last_workout >= plan.inactivity_alert_days
    ):
        alerts.append(
            SmartAlertItem(
                id="inactivity-alert",
                type="inactivity",
                severity="warning",
                title=f"ไม่ได้บันทึกการออกกำลังกายมา {overall.days_since_last_workout} วันแล้ว",
                message=(
                    f"ห่างจากการออกกำลังกายครั้งล่าสุด {overall.days_since_last_workout} วัน "
                    f"(ตั้งเตือนไว้ที่ {plan.inactivity_alert_days} วัน) แค่ขยับเบาๆ 20 นาทีก็นับเริ่มต้นใหม่ได้แล้ว!"
                ),
            )
        )

    # 4. ROI target reached celebration (primary membership + any secondary active memberships)
    if (
        roi.is_gym_member
        and roi.target_cost_per_visit is not None
        and roi.current_cost_per_visit is not None
        and roi.current_cost_per_visit <= roi.target_cost_per_visit
    ):
        alerts.append(
            SmartAlertItem(
                id="roi-target-reached",
                type="roi_milestone",
                severity="success",
                title="คุ้มค่าตามเป้าหมายค่าสมาชิกยิมแล้ว!",
                message=(
                    f"สมาชิก {roi.gym_name} ของคุณเฉลี่ยเหลือ "
                    f"{roi.current_cost_per_visit:,.2f} {roi.currency}/ครั้ง "
                    f"(เป้าหมาย {roi.target_cost_per_visit:,.2f} {roi.currency}) "
                    f"จากการเข้ายิมทั้งหมด {roi.gym_visits_in_period} ครั้ง"
                ),
            )
        )

    for m_roi in memberships_roi:
        if m_roi.membership_id == primary_membership_id or not m_roi.is_active:
            continue
        if (
            m_roi.target_cost_per_visit is not None
            and m_roi.current_cost_per_visit is not None
            and m_roi.current_cost_per_visit <= m_roi.target_cost_per_visit
        ):
            alerts.append(
                SmartAlertItem(
                    id=f"roi-target-reached-{m_roi.membership_id}",
                    type="roi_milestone",
                    severity="success",
                    title=f"คุ้มค่าตามเป้าหมาย {m_roi.name} แล้ว!",
                    message=(
                        f"สมาชิก {m_roi.name} ของคุณเฉลี่ยเหลือ "
                        f"{m_roi.current_cost_per_visit:,.2f} {m_roi.currency}/ครั้ง "
                        f"(เป้าหมาย {m_roi.target_cost_per_visit:,.2f} {m_roi.currency}) "
                        f"จากการใช้งานทั้งหมด {m_roi.gym_visits_in_period} ครั้ง"
                    ),
                )
            )

    # 5. Weekly goal met celebration
    if overall.weekly_goal_met:
        alerts.append(
            SmartAlertItem(
                id="weekly-goal-met",
                type="weekly_goal_met",
                severity="success",
                title="พิชิตเป้าหมายสัปดาห์นี้สำเร็จแล้ว!",
                message=(
                    f"ยอดเยี่ยมมาก! สัปดาห์นี้คุณออกกำลังกายครบ "
                    f"{overall.this_week_total}/{overall.weekly_goal_days} ครั้งแล้ว "
                    f"(สตรีคต่อเนื่อง {overall.weekly_streak} สัปดาห์)"
                ),
            )
        )

    return alerts


def _build_map_location_analytics(
    plan: MembershipPlan,
    checkins: list[CheckIn],
    membership_name_by_id: dict[str, str],
) -> tuple[list[MapLocationSummary], list[UnpinnedLocationSummary]]:
    """Aggregate pinned locations, GPS-tagged check-ins, and unpinned named locations."""
    category_order = {cat: idx for idx, cat in enumerate(ALL_CATEGORIES)}

    pin_by_name: dict[str, dict[str, Any]] = {}
    map_groups: dict[str, dict[str, Any]] = {}

    for raw_pin in plan.location_pins or []:
        if not isinstance(raw_pin, dict):
            continue
        raw_name = str(raw_pin.get("name", "")).strip()
        lat = raw_pin.get("latitude")
        lng = raw_pin.get("longitude")
        if not raw_name or lat is None or lng is None:
            continue
        norm_name = raw_name.lower()
        if norm_name in pin_by_name:
            continue
        norm_lat = 0.0 if float(lat) == 0.0 else float(lat)
        norm_lng = 0.0 if float(lng) == 0.0 else float(lng)
        address = raw_pin.get("address")
        clean_address = str(address).strip() if address is not None else None
        clean_address = clean_address or None

        key = f"loc:{norm_name}"
        pin_by_name[norm_name] = {
            "key": key,
            "name": raw_name,
            "latitude": norm_lat,
            "longitude": norm_lng,
            "address": clean_address,
        }
        map_groups[key] = {
            "key": key,
            "name": raw_name,
            "latitude": norm_lat,
            "longitude": norm_lng,
            "address": clean_address,
            "total_visits": 0,
            "gym_visits": 0,
            "non_gym_visits": 0,
            "categories": defaultdict(int),
            "membership_ids": [],
            "membership_names": [],
            "last_visit_date": None,
        }

    unpinned_groups: dict[str, dict[str, Any]] = {}

    for c in checkins:
        clean_loc = c.location_name.strip() if c.location_name else ""
        norm_loc = clean_loc.lower()

        target_group: dict[str, Any] | None = None

        if c.latitude is not None and c.longitude is not None:
            lat = 0.0 if float(c.latitude) == 0.0 else float(c.latitude)
            lng = 0.0 if float(c.longitude) == 0.0 else float(c.longitude)
            if clean_loc:
                key = f"loc:{norm_loc}"
                if key not in map_groups:
                    map_groups[key] = {
                        "key": key,
                        "name": clean_loc,
                        "latitude": lat,
                        "longitude": lng,
                        "address": None,
                        "total_visits": 0,
                        "gym_visits": 0,
                        "non_gym_visits": 0,
                        "categories": defaultdict(int),
                        "membership_ids": [],
                        "membership_names": [],
                        "last_visit_date": None,
                    }
                target_group = map_groups[key]
            else:
                key = f"gps:{lat:.4f},{lng:.4f}"
                if key not in map_groups:
                    map_groups[key] = {
                        "key": key,
                        "name": "ตำแหน่ง GPS",
                        "latitude": lat,
                        "longitude": lng,
                        "address": None,
                        "total_visits": 0,
                        "gym_visits": 0,
                        "non_gym_visits": 0,
                        "categories": defaultdict(int),
                        "membership_ids": [],
                        "membership_names": [],
                        "last_visit_date": None,
                    }
                target_group = map_groups[key]
        elif norm_loc and norm_loc in pin_by_name:
            pin_key = pin_by_name[norm_loc]["key"]
            target_group = map_groups[pin_key]
        elif clean_loc:
            if norm_loc not in unpinned_groups:
                unpinned_groups[norm_loc] = {
                    "name": clean_loc,
                    "total_visits": 0,
                    "gym_visits": 0,
                    "non_gym_visits": 0,
                    "last_visit_date": None,
                }
            ug = unpinned_groups[norm_loc]
            ug["total_visits"] += 1
            if c.venue_type == "gym":
                ug["gym_visits"] += 1
            else:
                ug["non_gym_visits"] += 1
            if ug["last_visit_date"] is None or c.checkin_date > ug["last_visit_date"]:
                ug["last_visit_date"] = c.checkin_date
            continue
        else:
            continue

        target_group["total_visits"] += 1
        if c.venue_type == "gym":
            target_group["gym_visits"] += 1
        else:
            target_group["non_gym_visits"] += 1
        target_group["categories"][c.category] += 1
        if c.membership_id is not None:
            if c.membership_id not in target_group["membership_ids"]:
                target_group["membership_ids"].append(c.membership_id)
            m_name = membership_name_by_id.get(c.membership_id)
            if m_name and m_name not in target_group["membership_names"]:
                target_group["membership_names"].append(m_name)
        if (
            target_group["last_visit_date"] is None
            or c.checkin_date > target_group["last_visit_date"]
        ):
            target_group["last_visit_date"] = c.checkin_date

    map_locations: list[MapLocationSummary] = []
    for grp in map_groups.values():
        cat_counts: dict[str, int] = dict(
            sorted(
                grp["categories"].items(),
                key=lambda item: category_order.get(item[0], 99),
            )
        )
        top_cat: WorkoutCategory | None = None
        if cat_counts:
            top_cat = min(
                cat_counts.keys(),
                key=lambda cat: (-cat_counts[cat], category_order.get(cat, 99)),
            )  # type: ignore[assignment]

        map_locations.append(
            MapLocationSummary(
                key=grp["key"],
                name=grp["name"],
                latitude=grp["latitude"],
                longitude=grp["longitude"],
                address=grp["address"],
                total_visits=grp["total_visits"],
                gym_visits=grp["gym_visits"],
                non_gym_visits=grp["non_gym_visits"],
                top_category=top_cat,
                categories=cat_counts,
                membership_ids=grp["membership_ids"],
                membership_names=grp["membership_names"],
                last_visit_date=grp["last_visit_date"],
            )
        )

    map_locations.sort(key=lambda item: (-item.total_visits, item.name.lower(), item.name))

    unpinned_locations = [
        UnpinnedLocationSummary(
            name=grp["name"],
            total_visits=grp["total_visits"],
            gym_visits=grp["gym_visits"],
            non_gym_visits=grp["non_gym_visits"],
            last_visit_date=grp["last_visit_date"],
        )
        for grp in unpinned_groups.values()
    ]
    unpinned_locations.sort(key=lambda item: (-item.total_visits, item.name.lower(), item.name))

    return map_locations, unpinned_locations


def compute_analytics_summary(
    db: Session,
    user: User,
    as_of_date: date | None = None,
) -> AnalyticsSummary:
    """Compute full multi-membership ROI, consistency, category, trend, heatmap, and smart alert analytics."""
    plan = get_or_create_membership(db, user, auto_migrate_memberships=True)
    memberships = ensure_initial_membership(db, user, plan)
    tz = get_user_zoneinfo(user.timezone)
    today = as_of_date or datetime.now(tz).date()

    checkins = list(
        db.scalars(
            select(CheckIn)
            .where(CheckIn.user_id == user.id)
            .order_by(CheckIn.checkin_date.asc(), CheckIn.created_at.asc())
        ).all()
    )

    # --- Per-Membership ROI (strictly venue_type == "gym" AND membership_id == m.id AND within [start, end]) ---
    memberships_roi: list[MembershipRoiOut] = []
    period_checkins_by_membership: dict[str, list[CheckIn]] = {}

    for m in memberships:
        m_all_checkins = [
            c for c in checkins if c.venue_type == "gym" and c.membership_id == m.id
        ]
        m_period_checkins = [
            c for c in m_all_checkins if m.start_date <= c.checkin_date <= m.end_date
        ]
        period_checkins_by_membership[m.id] = m_period_checkins

        metrics = _compute_roi_metrics(
            raw_total_cost=m.total_cost,
            start_date=m.start_date,
            end_date=m.end_date,
            target_cost_per_visit=m.target_cost_per_visit,
            period_checkins=m_period_checkins,
            today=today,
        )

        m_month_gym: dict[str, int] = defaultdict(int)
        for c in m_all_checkins:
            ym = f"{c.checkin_date.year:04d}-{c.checkin_date.month:02d}"
            m_month_gym[ym] += 1

        m_monthly_trend: list[MonthlyTrendItem] = []
        m_total_cost = metrics["total_cost"]
        for offset in range(-11, 1):
            y, mo = _shift_month(today.year, today.month, offset)
            ym = f"{y:04d}-{mo:02d}"
            m_end = _month_end_date(y, mo)
            g_cnt = m_month_gym.get(ym, 0)
            cum_gym = sum(1 for c in m_period_checkins if c.checkin_date <= m_end)
            cum_cpv = round(m_total_cost / cum_gym, 2) if cum_gym > 0 else None
            m_monthly_trend.append(
                MonthlyTrendItem(
                    month=ym,
                    total_count=g_cnt,
                    gym_count=g_cnt,
                    non_gym_count=0,
                    cumulative_gym_visits=cum_gym,
                    cumulative_cost_per_visit=cum_cpv,
                )
            )

        memberships_roi.append(
            MembershipRoiOut(
                membership_id=m.id,
                name=m.name,
                is_active=m.is_active,
                locations=list(m.locations or []),
                default_category=m.default_category,  # type: ignore[arg-type]
                currency=m.currency,
                start_date=m.start_date,
                end_date=m.end_date,
                target_cost_per_visit=m.target_cost_per_visit,
                monthly_trend=m_monthly_trend,
                **metrics,
            )
        )

    # --- Primary Membership ROI (legacy top-level field pointing to primary active membership) ---
    primary_roi_out = next((item for item in memberships_roi if item.is_active), None)
    if primary_roi_out is not None and plan.is_gym_member:
        primary_membership_id: str | None = primary_roi_out.membership_id
        gym_period_checkins = period_checkins_by_membership[primary_roi_out.membership_id]
        total_cost = primary_roi_out.total_cost
        membership_roi = MembershipROISummary(
            is_gym_member=True,
            gym_name=primary_roi_out.name,
            total_cost=primary_roi_out.total_cost,
            currency=primary_roi_out.currency,
            start_date=primary_roi_out.start_date,
            end_date=primary_roi_out.end_date,
            target_cost_per_visit=primary_roi_out.target_cost_per_visit,
            gym_visits_in_period=primary_roi_out.gym_visits_in_period,
            current_cost_per_visit=primary_roi_out.current_cost_per_visit,
            next_visit_cost_per_visit=primary_roi_out.next_visit_cost_per_visit,
            savings_on_next_visit=primary_roi_out.savings_on_next_visit,
            target_visits_needed=primary_roi_out.target_visits_needed,
            visits_remaining_to_target=primary_roi_out.visits_remaining_to_target,
            days_total=primary_roi_out.days_total,
            days_elapsed=primary_roi_out.days_elapsed,
            days_remaining=primary_roi_out.days_remaining,
            time_progress_pct=primary_roi_out.time_progress_pct,
            visit_progress_pct=primary_roi_out.visit_progress_pct,
            projected_annual_visits=primary_roi_out.projected_annual_visits,
            projected_cost_per_visit=primary_roi_out.projected_cost_per_visit,
            required_weekly_gym_pace=primary_roi_out.required_weekly_gym_pace,
        )
    else:
        primary_membership_id = None
        gym_period_checkins = [
            c
            for c in checkins
            if c.venue_type == "gym"
            and c.membership_id is None
            and plan.start_date <= c.checkin_date <= plan.end_date
        ]
        fallback_metrics = _compute_roi_metrics(
            raw_total_cost=plan.total_cost,
            start_date=plan.start_date,
            end_date=plan.end_date,
            target_cost_per_visit=plan.target_cost_per_visit,
            period_checkins=gym_period_checkins,
            today=today,
        )
        total_cost = fallback_metrics["total_cost"]
        membership_roi = MembershipROISummary(
            is_gym_member=plan.is_gym_member,
            gym_name=plan.gym_name,
            currency=plan.currency,
            start_date=plan.start_date,
            end_date=plan.end_date,
            target_cost_per_visit=plan.target_cost_per_visit,
            **fallback_metrics,
        )

    # --- Overall Stats ---
    total_workouts = len(checkins)
    gym_workouts = sum(1 for c in checkins if c.venue_type == "gym")
    non_gym_workouts = total_workouts - gym_workouts

    today_checkins = [c for c in checkins if c.checkin_date == today]
    today_checkins_count = len(today_checkins)
    checked_in_today = today_checkins_count > 0

    week_start = _week_start_monday(today)
    week_end = week_start + timedelta(days=6)
    this_week_checkins = [c for c in checkins if week_start <= c.checkin_date <= week_end]
    this_week_total = len(this_week_checkins)
    this_week_gym = sum(1 for c in this_week_checkins if c.venue_type == "gym")
    this_week_non_gym = this_week_total - this_week_gym

    weekly_goal_met = this_week_total >= plan.weekly_goal_days
    is_rest_mode_active = plan.rest_mode_until is not None and plan.rest_mode_until >= today

    past_or_today_dates = [c.checkin_date for c in checkins if c.checkin_date <= today]
    if past_or_today_dates:
        days_since_last_workout: int | None = (today - max(past_or_today_dates)).days
    elif checkins:
        days_since_last_workout = 0
    else:
        days_since_last_workout = None

    weekly_streak = _compute_weekly_streak(
        checkins=checkins,
        today=today,
        weekly_goal_days=plan.weekly_goal_days,
        rest_mode_until=plan.rest_mode_until,
    )

    overall_stats = OverallStatsSummary(
        total_workouts=total_workouts,
        gym_workouts=gym_workouts,
        non_gym_workouts=non_gym_workouts,
        checked_in_today=checked_in_today,
        today_checkins_count=today_checkins_count,
        this_week_total=this_week_total,
        this_week_gym=this_week_gym,
        this_week_non_gym=this_week_non_gym,
        weekly_goal_days=plan.weekly_goal_days,
        weekly_goal_met=weekly_goal_met,
        weekly_streak=weekly_streak,
        days_since_last_workout=days_since_last_workout,
        is_rest_mode_active=is_rest_mode_active,
    )

    # --- Category Breakdown (all 7 categories) ---
    cat_gym: dict[str, int] = defaultdict(int)
    cat_non_gym: dict[str, int] = defaultdict(int)
    for c in checkins:
        if c.venue_type == "gym":
            cat_gym[c.category] += 1
        else:
            cat_non_gym[c.category] += 1

    category_breakdown: list[CategoryBreakdownItem] = []
    for cat in ALL_CATEGORIES:
        g_cnt = cat_gym.get(cat, 0)
        ng_cnt = cat_non_gym.get(cat, 0)
        t_cnt = g_cnt + ng_cnt
        pct = round((t_cnt / total_workouts) * 100.0, 1) if total_workouts > 0 else 0.0
        category_breakdown.append(
            CategoryBreakdownItem(
                category=cat,
                total_count=t_cnt,
                gym_count=g_cnt,
                non_gym_count=ng_cnt,
                percentage=pct,
            )
        )

    # --- Monthly Trend (last 12 months chronological) ---
    month_gym: dict[str, int] = defaultdict(int)
    month_non_gym: dict[str, int] = defaultdict(int)
    for c in checkins:
        ym = f"{c.checkin_date.year:04d}-{c.checkin_date.month:02d}"
        if c.venue_type == "gym":
            month_gym[ym] += 1
        else:
            month_non_gym[ym] += 1

    monthly_trend: list[MonthlyTrendItem] = []
    for offset in range(-11, 1):
        y, mo = _shift_month(today.year, today.month, offset)
        ym = f"{y:04d}-{mo:02d}"
        m_end = _month_end_date(y, mo)
        g_cnt = month_gym.get(ym, 0)
        ng_cnt = month_non_gym.get(ym, 0)
        cum_gym = sum(1 for c in gym_period_checkins if c.checkin_date <= m_end)
        cum_cpv = round(total_cost / cum_gym, 2) if cum_gym > 0 else None
        monthly_trend.append(
            MonthlyTrendItem(
                month=ym,
                total_count=g_cnt + ng_cnt,
                gym_count=g_cnt,
                non_gym_count=ng_cnt,
                cumulative_gym_visits=cum_gym,
                cumulative_cost_per_visit=cum_cpv,
            )
        )

    # --- Heatmap (last 365 days, only dates with count > 0) ---
    heatmap_start = today - timedelta(days=364)
    heatmap_end = today
    day_buckets: dict[date, list[CheckIn]] = defaultdict(list)
    for c in checkins:
        if heatmap_start <= c.checkin_date <= heatmap_end:
            day_buckets[c.checkin_date].append(c)

    category_order = {cat: idx for idx, cat in enumerate(ALL_CATEGORIES)}
    heatmap: list[HeatmapDayItem] = []
    for day_date in sorted(day_buckets.keys()):
        day_items = day_buckets[day_date]
        g_cnt = sum(1 for c in day_items if c.venue_type == "gym")
        ng_cnt = len(day_items) - g_cnt
        cats: list[WorkoutCategory] = sorted(
            {c.category for c in day_items},  # type: ignore[misc]
            key=lambda cat: category_order.get(cat, 99),
        )
        heatmap.append(
            HeatmapDayItem(
                date=day_date,
                count=len(day_items),
                gym_count=g_cnt,
                non_gym_count=ng_cnt,
                categories=cats,
            )
        )

    # --- Smart Alerts ---
    smart_alerts = _build_smart_alerts(
        plan=plan,
        today=today,
        today_checkins=today_checkins,
        roi=membership_roi,
        memberships_roi=memberships_roi,
        primary_membership_id=primary_membership_id,
        overall=overall_stats,
    )

    # --- Map Locations & Unpinned Locations ---
    membership_name_by_id = {m.id: m.name for m in memberships}
    map_locations, unpinned_locations = _build_map_location_analytics(
        plan=plan,
        checkins=checkins,
        membership_name_by_id=membership_name_by_id,
    )

    return AnalyticsSummary(
        as_of_date=today,
        timezone=str(tz),
        membership_roi=membership_roi,
        memberships_roi=memberships_roi,
        overall_stats=overall_stats,
        category_breakdown=category_breakdown,
        monthly_trend=monthly_trend,
        heatmap=heatmap,
        heatmap_start_date=heatmap_start,
        heatmap_end_date=heatmap_end,
        smart_alerts=smart_alerts,
        map_locations=map_locations,
        unpinned_locations=unpinned_locations,
    )
