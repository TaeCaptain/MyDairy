"""Tests for membership defaults, ROI accuracy, streaks, rest mode, and smart alerts."""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import User
from app.schemas import MembershipUpdate
from app.services.analytics import compute_analytics_summary
from tests.conftest import auth_headers, register_user


def test_membership_autocreate_and_update_validation(client: TestClient) -> None:
    auth = register_user(client, email="member@example.com")
    headers = auth_headers(auth["access_token"])

    # Auto-created default plan
    res = client.get("/api/v1/membership", headers=headers)
    assert res.status_code == 200
    plan = res.json()
    assert plan["is_gym_member"] is True
    assert plan["gym_name"] == "My Gym"
    assert plan["total_cost"] == 18000.0
    assert plan["currency"] == "THB"
    assert plan["target_cost_per_visit"] == 150.0
    assert plan["weekly_goal_days"] == 3
    assert plan["planned_sessions"] == []
    assert plan["inactivity_alert_days"] == 4
    assert plan["rest_mode_until"] is None
    assert (date.fromisoformat(plan["end_date"]) - date.fromisoformat(plan["start_date"])).days == 365

    # Invalid date range (end < start) -> 422
    bad_dates = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Jetts 24h",
            "total_cost": 15000,
            "currency": "THB",
            "start_date": "2026-06-01",
            "end_date": "2026-05-01",
            "target_cost_per_visit": 120,
            "weekly_goal_days": 4,
            "planned_sessions": [],
            "inactivity_alert_days": 5,
            "rest_mode_until": None,
        },
    )
    assert bad_dates.status_code == 422

    # Valid full update including non-member toggle & planned sessions
    valid_update = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": False,
            "gym_name": "Outdoor & Home",
            "total_cost": 0,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": None,
            "weekly_goal_days": 4,
            "planned_sessions": [
                {
                    "id": "mon-run",
                    "weekday": 0,
                    "venue_type": "non_gym",
                    "category": "running",
                    "time": "06:30",
                    "location": "Lumphini Park",
                    "note": "Easy 5K",
                }
            ],
            "inactivity_alert_days": 3,
            "rest_mode_until": "2026-06-15",
        },
    )
    assert valid_update.status_code == 200
    updated = valid_update.json()
    assert updated["is_gym_member"] is False
    assert len(updated["planned_sessions"]) == 1
    assert updated["planned_sessions"][0]["location"] == "Lumphini Park"
    assert updated["rest_mode_until"] == "2026-06-15"


def test_dual_venue_roi_never_diluted_by_non_gym(client: TestClient, db_session: Session) -> None:
    auth = register_user(client, email="roi@example.com")
    headers = auth_headers(auth["access_token"])

    # Set deterministic 1-year gym plan: 18,000 THB, target 150 THB/visit -> 120 target visits
    start = date(2026, 1, 1)
    end = date(2026, 12, 31)
    as_of = date(2026, 2, 19)  # Day 50 of 365 (Thursday, weekday=3)

    res = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Virgin Active",
            "total_cost": 18000.0,
            "currency": "THB",
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "target_cost_per_visit": 150.0,
            "weekly_goal_days": 3,
            "planned_sessions": [
                {
                    "id": "thu-weights",
                    "weekday": 3,  # Thursday
                    "venue_type": "gym",
                    "category": "weight_training",
                    "time": "18:30",
                    "location": "Virgin Active EmQuartier",
                    "note": "Pull day",
                }
            ],
            "inactivity_alert_days": 4,
            "rest_mode_until": None,
        },
    )
    assert res.status_code == 200

    # Log 10 gym visits inside period, 1 gym visit BEFORE period, and 5 non_gym visits inside period
    for i in range(10):
        d = date(2026, 1, 5) + timedelta(days=i * 4)  # Jan 5 .. Feb 10 (all <= Feb 19)
        r = client.post(
            "/api/v1/checkins",
            headers=headers,
            json={"checkin_date": d.isoformat(), "venue_type": "gym", "category": "weight_training"},
        )
        assert r.status_code == 201

    # Out-of-period gym visit (must NOT count toward membership ROI)
    r_old = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={"checkin_date": "2025-12-20", "venue_type": "gym", "category": "cardio"},
    )
    assert r_old.status_code == 201

    # 5 non_gym visits inside period (must NOT dilute gym cost/visit!)
    for i in range(5):
        d = date(2026, 1, 10) + timedelta(days=i * 6)
        r = client.post(
            "/api/v1/checkins",
            headers=headers,
            json={"checkin_date": d.isoformat(), "venue_type": "non_gym", "category": "running"},
        )
        assert r.status_code == 201

    user = db_session.scalar(select(User).where(User.email == "roi@example.com"))
    assert user is not None

    summary = compute_analytics_summary(db=db_session, user=user, as_of_date=as_of)

    roi = summary.membership_roi
    assert roi.gym_visits_in_period == 10
    assert roi.current_cost_per_visit == 1800.0  # 18000 / 10 (NOT / 15 or / 16!)
    assert roi.next_visit_cost_per_visit == 1636.36  # 18000 / 11
    assert roi.savings_on_next_visit == 163.64
    assert roi.target_visits_needed == 120
    assert roi.visits_remaining_to_target == 110
    assert roi.days_total == 365
    assert roi.days_elapsed == 50
    assert roi.days_remaining == 315
    assert roi.projected_annual_visits == 73.0  # (10 / 50) * 365
    assert roi.projected_cost_per_visit == 246.58  # 18000 / 73
    assert roi.required_weekly_gym_pace == 2.44  # 110 / (315 / 7)

    overall = summary.overall_stats
    assert overall.total_workouts == 16
    assert overall.gym_workouts == 11
    assert overall.non_gym_workouts == 5
    assert overall.checked_in_today is False
    assert overall.days_since_last_workout == 9  # last was Feb 10, as_of Feb 19

    # All 7 categories returned
    assert len(summary.category_breakdown) == 7
    cat_map = {item.category: item for item in summary.category_breakdown}
    assert cat_map["weight_training"].gym_count == 10
    assert cat_map["running"].non_gym_count == 5
    assert cat_map["climbing"].total_count == 0

    # 12 months trend returned chronologically
    assert len(summary.monthly_trend) == 12
    assert summary.monthly_trend[-1].month == "2026-02"
    assert summary.monthly_trend[-1].cumulative_gym_visits == 10
    assert summary.monthly_trend[-1].cumulative_cost_per_visit == 1800.0

    # Heatmap bounds & non-empty dates only
    assert summary.heatmap_start_date == as_of - timedelta(days=364)
    assert summary.heatmap_end_date == as_of
    assert all(day.count > 0 for day in summary.heatmap)

    # Smart alerts: planned session today (Thu), weekly catch-up (Thu, 0/3), inactivity (9 >= 4)
    alert_map = {a.type: a for a in summary.smart_alerts}
    assert "planned_session_today" in alert_map
    assert "weekly_catchup" in alert_map
    assert "inactivity" in alert_map
    # Verify natural Thai localization
    assert "แผนวันนี้:" in alert_map["planned_session_today"].title
    assert "เวทเทรนนิ่ง" in alert_map["planned_session_today"].title
    assert "เป้าหมายสัปดาห์นี้" in alert_map["weekly_catchup"].title
    assert "ไม่ได้บันทึกการออกกำลังกายมา" in alert_map["inactivity"].title

    # Now log today's planned gym weight_training session -> planned alert disappears!
    client.post(
        "/api/v1/checkins",
        headers=headers,
        json={"checkin_date": as_of.isoformat(), "venue_type": "gym", "category": "weight_training"},
    )
    summary_after = compute_analytics_summary(db=db_session, user=user, as_of_date=as_of)
    alert_types_after = {a.type for a in summary_after.smart_alerts}
    assert "planned_session_today" not in alert_types_after
    assert "inactivity" not in alert_types_after
    assert summary_after.overall_stats.checked_in_today is True
    assert summary_after.membership_roi.gym_visits_in_period == 11


def test_weekly_streak_rest_mode_and_roi_celebration(
    client: TestClient,
    db_session: Session,
) -> None:
    auth = register_user(client, email="streak@example.com")
    headers = auth_headers(auth["access_token"])

    # Week 0 (current): Mon 2026-05-18 .. Sun 2026-05-24, as_of = Fri 2026-05-22
    # Week -1 (rest week): Mon 2026-05-11 .. Sun 2026-05-17 -> 0 workouts, covered by rest_mode_until=2026-05-15
    # Week -2: Mon 2026-05-04 .. Sun 2026-05-10 -> 2 workouts (goal=2)
    as_of = date(2026, 5, 22)

    client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Mini Gym",
            "total_cost": 400.0,
            "currency": "THB",
            "start_date": "2026-05-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": 100.0,
            "weekly_goal_days": 2,
            "planned_sessions": [],
            "inactivity_alert_days": 3,
            "rest_mode_until": "2026-05-15",
        },
    )

    # 2 gym workouts in Week -2 + 2 gym workouts in Current Week => 4 gym visits => 400/4 = 100 THB (target hit!)
    for d in ["2026-05-05", "2026-05-07", "2026-05-19", "2026-05-21"]:
        res = client.post(
            "/api/v1/checkins",
            headers=headers,
            json={"checkin_date": d, "venue_type": "gym", "category": "weight_training"},
        )
        assert res.status_code == 201

    user = db_session.scalar(select(User).where(User.email == "streak@example.com"))
    assert user is not None

    summary = compute_analytics_summary(db=db_session, user=user, as_of_date=as_of)
    # Current week (2/2) + Week -1 skipped via rest_mode_until + Week -2 (2/2) => streak = 2
    assert summary.overall_stats.weekly_streak == 2
    assert summary.overall_stats.weekly_goal_met is True
    assert summary.membership_roi.current_cost_per_visit == 100.0
    assert summary.membership_roi.visits_remaining_to_target == 0
    assert summary.membership_roi.required_weekly_gym_pace == 0.0

    alert_map = {a.type: a for a in summary.smart_alerts}
    assert "roi_milestone" in alert_map
    assert "weekly_goal_met" in alert_map
    assert "คุ้มค่าตามเป้าหมาย" in alert_map["roi_milestone"].title
    assert "พิชิตเป้าหมายสัปดาห์นี้" in alert_map["weekly_goal_met"].title

    # Verify HTTP endpoint GET /api/v1/analytics/summary responds cleanly
    api_res = client.get("/api/v1/analytics/summary", headers=headers)
    assert api_res.status_code == 200
    body = api_res.json()
    assert "membership_roi" in body
    assert "overall_stats" in body
    assert "category_breakdown" in body
    assert "monthly_trend" in body
    assert "heatmap" in body
    assert "smart_alerts" in body


def test_zero_visits_roi_and_active_rest_mode_suppresses_warnings(
    client: TestClient,
    db_session: Session,
) -> None:
    auth = register_user(client, email="rest@example.com")
    headers = auth_headers(auth["access_token"])

    as_of = date(2026, 6, 12)  # Friday (weekday=4)
    client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Rest Gym",
            "total_cost": 12000.0,
            "currency": "THB",
            "start_date": "2026-06-01",
            "end_date": "2027-05-31",
            "target_cost_per_visit": 100.0,
            "weekly_goal_days": 3,
            "planned_sessions": [
                {
                    "id": "fri-1",
                    "weekday": 4,
                    "venue_type": "gym",
                    "category": "cardio",
                    "time": "18:00",
                }
            ],
            "inactivity_alert_days": 3,
            "rest_mode_until": "2026-06-20",
        },
    )

    # Log one old non_gym session 10 days ago (so days_since_last_workout == 10 >= 3, gym visits == 0)
    client.post(
        "/api/v1/checkins",
        headers=headers,
        json={"checkin_date": "2026-06-02", "venue_type": "non_gym", "category": "running"},
    )

    user = db_session.scalar(select(User).where(User.email == "rest@example.com"))
    assert user is not None

    summary = compute_analytics_summary(db=db_session, user=user, as_of_date=as_of)
    roi = summary.membership_roi
    assert roi.gym_visits_in_period == 0
    assert roi.current_cost_per_visit is None
    assert roi.next_visit_cost_per_visit == 12000.0
    assert roi.savings_on_next_visit is None
    assert roi.projected_annual_visits is None
    assert roi.projected_cost_per_visit is None
    assert roi.target_visits_needed == 120
    assert roi.visits_remaining_to_target == 120

    assert summary.overall_stats.is_rest_mode_active is True
    assert summary.overall_stats.days_since_last_workout == 10
    # Rest mode suppresses planned_session_today, weekly_catchup, and inactivity alerts
    assert summary.smart_alerts == []


def test_membership_rejects_non_finite_floats(client: TestClient) -> None:
    base_kwargs = {
        "is_gym_member": True,
        "gym_name": "Jetts 24h",
        "total_cost": 18000.0,
        "currency": "THB",
        "start_date": date(2026, 1, 1),
        "end_date": date(2026, 12, 31),
        "target_cost_per_visit": 150.0,
        "weekly_goal_days": 3,
        "planned_sessions": [],
        "inactivity_alert_days": 4,
        "rest_mode_until": None,
    }

    for bad_val in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValidationError):
            MembershipUpdate(**{**base_kwargs, "total_cost": bad_val})
        with pytest.raises(ValidationError):
            MembershipUpdate(**{**base_kwargs, "target_cost_per_visit": bad_val})

    auth = register_user(client, email="nanfloat@example.com")
    headers = auth_headers(auth["access_token"])

    # Also verify HTTP layer rejects NaN / Infinity in JSON payloads
    for bad_literal in ("NaN", "Infinity", "-Infinity"):
        raw_body = (
            '{"is_gym_member":true,"gym_name":"Test Gym","total_cost":'
            + bad_literal
            + ',"currency":"THB","start_date":"2026-01-01","end_date":"2026-12-31",'
            '"target_cost_per_visit":150,"weekly_goal_days":3,"planned_sessions":[],'
            '"inactivity_alert_days":4,"rest_mode_until":null}'
        )
        res = client.put(
            "/api/v1/membership",
            headers={**headers, "Content-Type": "application/json"},
            content=raw_body,
        )
        assert res.status_code == 422

        raw_body_target = (
            '{"is_gym_member":true,"gym_name":"Test Gym","total_cost":18000,'
            '"currency":"THB","start_date":"2026-01-01","end_date":"2026-12-31",'
            '"target_cost_per_visit":'
            + bad_literal
            + ',"weekly_goal_days":3,"planned_sessions":[],'
            '"inactivity_alert_days":4,"rest_mode_until":null}'
        )
        res_target = client.put(
            "/api/v1/membership",
            headers={**headers, "Content-Type": "application/json"},
            content=raw_body_target,
        )
        assert res_target.status_code == 422

