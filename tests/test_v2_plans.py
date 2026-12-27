"""Comprehensive tests for v2.1 Scheduled Future Workout Plans & Smart Reminders."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings
from app.database import create_db_engine, get_db, init_db
from app.main import create_app
from app.models import ScheduledPlan
from app.services.calendar_export import build_scheduled_plan_vevent
from tests.conftest import auth_headers, register_user


def _unfold_ics(ics_text: str) -> str:
    return ics_text.replace("\r\n ", "")


def test_scheduled_plans_crud_filters_ordering_and_validation(client: TestClient) -> None:
    auth = register_user(client, email="plans_crud@example.com", timezone="Asia/Bangkok")
    headers = auth_headers(auth["access_token"])

    # Trigger auto-created primary membership and add a secondary membership
    membership = client.get("/api/v1/membership", headers=headers).json()
    primary_id = membership["memberships"][0]["id"]
    primary_name = membership["memberships"][0]["name"]

    second_res = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": "Jetts Fitness Asoke",
            "total_cost": 12000,
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "locations": ["Asoke"],
        },
    )
    assert second_res.status_code == 201
    second_id = second_res.json()["id"]

    # 1. Create gym plan without membership_id -> defaults to primary active membership
    p1_res = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": "2026-07-15",
            "plan_time": "19:30",
            "venue_type": "gym",
            "category": "weight_training",
            "location_name": "Silom Branch",
            "duration_minutes": 75,
            "workout_tags": ["Push", "  chest ", "push"],
            "note": "Heavy bench",
            "reminder_mode": "both",
        },
    )
    assert p1_res.status_code == 201, p1_res.text
    p1 = p1_res.json()
    assert p1["membership_id"] == primary_id
    assert p1["membership_name"] == primary_name
    assert p1["status"] == "planned"
    assert p1["completed_checkin_id"] is None
    assert p1["workout_tags"] == ["Push", "chest"]
    assert p1["reminder_mode"] == "both"

    # 2. Create non_gym plan passing a membership_id -> forced to None
    p2_res = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": "2026-07-15",
            "plan_time": "06:30",
            "venue_type": "non_gym",
            "membership_id": primary_id,
            "category": "running",
            "location_name": "สวนลุมพินี",
            "duration_minutes": 45,
            "reminder_mode": "night_before",
        },
    )
    assert p2_res.status_code == 201
    p2 = p2_res.json()
    assert p2["membership_id"] is None
    assert p2["membership_name"] is None
    assert p2["reminder_mode"] == "night_before"

    # 3. Create earlier date plan linked to secondary membership
    p3_res = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": "2026-08-02",
            "plan_time": "08:00",
            "venue_type": "gym",
            "membership_id": second_id,
            "category": "class",
            "location_name": "Asoke",
            "reminder_mode": "same_day",
        },
    )
    assert p3_res.status_code == 201
    p3 = p3_res.json()
    assert p3["membership_id"] == second_id
    assert p3["membership_name"] == "Jetts Fitness Asoke"

    # 4. List ordering: plan_date ASC, plan_time ASC, created_at ASC
    all_plans = client.get("/api/v1/plans", headers=headers).json()
    assert [item["id"] for item in all_plans] == [p2["id"], p1["id"], p3["id"]]

    # 5. Query filters: month, from_date/to_date, status
    july_plans = client.get("/api/v1/plans?month=2026-07", headers=headers).json()
    assert [item["id"] for item in july_plans] == [p2["id"], p1["id"]]

    range_plans = client.get(
        "/api/v1/plans?from_date=2026-07-16&to_date=2026-08-31",
        headers=headers,
    ).json()
    assert [item["id"] for item in range_plans] == [p3["id"]]

    bad_range = client.get(
        "/api/v1/plans?from_date=2026-08-10&to_date=2026-08-01",
        headers=headers,
    )
    assert bad_range.status_code == 422

    # 6. PATCH reschedule, skip, reopen, venue switch
    reschedule = client.patch(
        f"/api/v1/plans/{p1['id']}",
        headers=headers,
        json={
            "plan_date": "2026-07-16",
            "plan_time": "17:00",
            "status": "skipped",
            "reminder_mode": "none",
        },
    )
    assert reschedule.status_code == 200
    p1_upd = reschedule.json()
    assert p1_upd["plan_date"] == "2026-07-16"
    assert p1_upd["plan_time"] == "17:00"
    assert p1_upd["status"] == "skipped"
    assert p1_upd["reminder_mode"] == "none"

    skipped_only = client.get("/api/v1/plans?status=skipped", headers=headers).json()
    assert [item["id"] for item in skipped_only] == [p1["id"]]

    # Reopen skipped -> planned and switch gym -> non_gym (clears membership_id)
    reopen = client.patch(
        f"/api/v1/plans/{p1['id']}",
        headers=headers,
        json={"status": "planned", "venue_type": "non_gym"},
    )
    assert reopen.status_code == 200
    assert reopen.json()["status"] == "planned"
    assert reopen.json()["membership_id"] is None

    # Switch non_gym -> gym without membership_id restores primary active membership
    back_to_gym = client.patch(
        f"/api/v1/plans/{p1['id']}",
        headers=headers,
        json={"venue_type": "gym"},
    )
    assert back_to_gym.status_code == 200
    assert back_to_gym.json()["membership_id"] == primary_id

    # Cannot directly set status='completed' via PATCH
    direct_complete = client.patch(
        f"/api/v1/plans/{p1['id']}",
        headers=headers,
        json={"status": "completed"},
    )
    assert direct_complete.status_code == 422

    # Validation checks on POST & PATCH
    assert (
        client.post(
            "/api/v1/plans",
            headers=headers,
            json={"plan_date": "2026-07-20", "plan_time": "25:00"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/plans",
            headers=headers,
            json={"plan_date": "2026-07-20", "duration_minutes": 0},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/plans",
            headers=headers,
            json={"plan_date": "2026-07-20", "duration_minutes": 1441},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/plans",
            headers=headers,
            json={"plan_date": "2026-07-20", "reminder_mode": "weekly"},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/api/v1/plans/{p1['id']}",
            headers=headers,
            json={"plan_time": None},
        ).status_code
        == 422
    )

    # 7. Deleting secondary membership nulls membership_id on p3 while keeping p3 intact
    del_mem = client.delete(f"/api/v1/memberships/{second_id}", headers=headers)
    assert del_mem.status_code == 204
    after_mem_del = client.get("/api/v1/plans", headers=headers).json()
    p3_after = next(item for item in after_mem_del if item["id"] == p3["id"])
    assert p3_after["membership_id"] is None
    assert p3_after["membership_name"] is None
    assert p3_after["location_name"] == "Asoke"

    # 8. Delete plan -> 204, subsequent delete -> 404
    del_plan = client.delete(f"/api/v1/plans/{p2['id']}", headers=headers)
    assert del_plan.status_code == 204
    assert client.delete(f"/api/v1/plans/{p2['id']}", headers=headers).status_code == 404


def test_scheduled_plans_strict_per_user_idor(client: TestClient) -> None:
    auth_a = register_user(client, email="owner_a@example.com")
    auth_b = register_user(client, email="other_b@example.com")
    headers_a = auth_headers(auth_a["access_token"])
    headers_b = auth_headers(auth_b["access_token"])

    mem_a = client.get("/api/v1/membership", headers=headers_a).json()["memberships"][0]["id"]
    plan_a = client.post(
        "/api/v1/plans",
        headers=headers_a,
        json={
            "plan_date": "2026-09-01",
            "plan_time": "18:00",
            "venue_type": "gym",
            "membership_id": mem_a,
            "category": "weight_training",
        },
    ).json()

    # User B cannot see User A's plans
    assert client.get("/api/v1/plans", headers=headers_b).json() == []

    # User B gets 404 on foreign plan operations
    assert (
        client.patch(
            f"/api/v1/plans/{plan_a['id']}",
            headers=headers_b,
            json={"note": "hacked"},
        ).status_code
        == 404
    )
    assert (
        client.post(f"/api/v1/plans/{plan_a['id']}/checkin", headers=headers_b).status_code == 404
    )
    assert client.delete(f"/api/v1/plans/{plan_a['id']}", headers=headers_b).status_code == 404
    assert (
        client.get(f"/api/v1/calendar/scheduled/{plan_a['id']}.ics", headers=headers_b).status_code
        == 404
    )

    # User B gets 404 when referencing User A's membership_id on create, patch, or checkin
    assert (
        client.post(
            "/api/v1/plans",
            headers=headers_b,
            json={
                "plan_date": "2026-09-02",
                "venue_type": "gym",
                "membership_id": mem_a,
            },
        ).status_code
        == 404
    )

    plan_b = client.post(
        "/api/v1/plans",
        headers=headers_b,
        json={"plan_date": "2026-09-02", "venue_type": "gym"},
    ).json()

    assert (
        client.patch(
            f"/api/v1/plans/{plan_b['id']}",
            headers=headers_b,
            json={"membership_id": mem_a},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/plans/{plan_b['id']}/checkin",
            headers=headers_b,
            json={"membership_id": mem_a},
        ).status_code
        == 404
    )


def test_plan_checkin_conversion_roi_isolation_and_duplicate_conflict(
    client: TestClient,
) -> None:
    auth = register_user(client, email="roi_plan@example.com", timezone="Asia/Bangkok")
    headers = auth_headers(auth["access_token"])

    today = datetime.now(UTC).date()
    # Set membership period covering a wide window around today
    start = (today - timedelta(days=30)).isoformat()
    end = (today + timedelta(days=300)).isoformat()
    plan_cfg = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Fitness First Central",
            "total_cost": 12000,
            "currency": "THB",
            "start_date": start,
            "end_date": end,
            "target_cost_per_visit": 150,
            "weekly_goal_days": 3,
            "planned_sessions": [],
            "inactivity_alert_days": 4,
            "rest_mode_until": None,
        },
    ).json()
    mem_id = plan_cfg["memberships"][0]["id"]

    # Create a scheduled gym plan for yesterday and one for next week
    yesterday = today - timedelta(days=1)
    next_week = today + timedelta(days=7)

    past_plan = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": yesterday.isoformat(),
            "plan_time": "18:00",
            "venue_type": "gym",
            "membership_id": mem_id,
            "category": "weight_training",
            "location_name": "Central World",
            "duration_minutes": 60,
            "workout_tags": ["Leg Day"],
            "note": "Squats",
        },
    ).json()

    future_plan = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": next_week.isoformat(),
            "plan_time": "07:00",
            "venue_type": "gym",
            "membership_id": mem_id,
            "category": "cardio",
            "location_name": "Central World",
            "duration_minutes": 45,
        },
    ).json()

    # ROI must NOT count planned workouts before /checkin
    before_roi = client.get("/api/v1/analytics/summary", headers=headers).json()
    assert before_roi["membership_roi"]["gym_visits_in_period"] == 0
    assert before_roi["membership_roi"]["current_cost_per_visit"] is None
    assert before_roi["overall_stats"]["total_workouts"] == 0

    # Convert past_plan to real CheckIn with no request body
    conv1_res = client.post(f"/api/v1/plans/{past_plan['id']}/checkin", headers=headers)
    assert conv1_res.status_code == 201, conv1_res.text
    conv1 = conv1_res.json()
    assert conv1["plan"]["status"] == "completed"
    assert conv1["plan"]["completed_checkin_id"] == conv1["checkin"]["id"]
    assert conv1["checkin"]["checkin_date"] == yesterday.isoformat()
    assert conv1["checkin"]["venue_type"] == "gym"
    assert conv1["checkin"]["membership_id"] == mem_id
    assert conv1["checkin"]["membership_name"] == "Fitness First Central"
    assert conv1["checkin"]["category"] == "weight_training"
    assert conv1["checkin"]["location_name"] == "Central World"
    assert conv1["checkin"]["duration_minutes"] == 60
    assert conv1["checkin"]["workout_tags"] == ["Leg Day"]
    assert conv1["checkin"]["note"] == "Squats"

    # Duplicate /checkin returns 409 Conflict with exact Thai detail
    dup_res = client.post(f"/api/v1/plans/{past_plan['id']}/checkin", headers=headers)
    assert dup_res.status_code == 409
    assert dup_res.json()["detail"] == "แผนนี้ถูกเช็คอินไปแล้ว"

    # ROI now counts exactly 1 gym visit (12000 / 1 = 12000.0)
    after_first_roi = client.get("/api/v1/analytics/summary", headers=headers).json()
    assert after_first_roi["membership_roi"]["gym_visits_in_period"] == 1
    assert after_first_roi["membership_roi"]["current_cost_per_visit"] == 12000.0

    # Check in future_plan early with overrides -> default checkin_date is user's local today
    conv2_res = client.post(
        f"/api/v1/plans/{future_plan['id']}/checkin",
        headers=headers,
        json={
            "duration_minutes": 50,
            "note": "Checked in early!",
            "workout_tags": ["HIIT"],
        },
    )
    assert conv2_res.status_code == 201, conv2_res.text
    conv2 = conv2_res.json()
    assert conv2["plan"]["status"] == "completed"
    assert conv2["checkin"]["duration_minutes"] == 50
    assert conv2["checkin"]["note"] == "Checked in early!"
    assert conv2["checkin"]["workout_tags"] == ["HIIT"]
    # Because plan_date is in the future (+7d), checkin_date defaults to user's local today (not next_week)
    assert conv2["checkin"]["checkin_date"] != next_week.isoformat()

    # ROI now counts 2 gym visits (12000 / 2 = 6000.0)
    after_second_roi = client.get("/api/v1/analytics/summary", headers=headers).json()
    assert after_second_roi["membership_roi"]["gym_visits_in_period"] == 2
    assert after_second_roi["membership_roi"]["current_cost_per_visit"] == 6000.0


def test_reminder_preferences_update_validation_and_legacy_preserve(client: TestClient) -> None:
    auth = register_user(client, email="reminders@example.com")
    headers = auth_headers(auth["access_token"])

    # Defaults on fresh user
    initial = client.get("/api/v1/membership", headers=headers).json()
    assert initial["reminder_night_before_time"] == "20:00"
    assert initial["reminder_same_day_lead_minutes"] == 60

    base_payload = {
        "is_gym_member": True,
        "gym_name": initial["gym_name"],
        "total_cost": initial["total_cost"],
        "currency": initial["currency"],
        "start_date": initial["start_date"],
        "end_date": initial["end_date"],
        "target_cost_per_visit": initial["target_cost_per_visit"],
        "weekly_goal_days": initial["weekly_goal_days"],
        "planned_sessions": [],
        "inactivity_alert_days": initial["inactivity_alert_days"],
        "rest_mode_until": None,
    }

    # Update reminder preferences
    updated = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            **base_payload,
            "reminder_night_before_time": "21:30",
            "reminder_same_day_lead_minutes": 45,
        },
    )
    assert updated.status_code == 200
    assert updated.json()["reminder_night_before_time"] == "21:30"
    assert updated.json()["reminder_same_day_lead_minutes"] == 45

    # Legacy PUT omitting reminder fields preserves existing preferences
    legacy_put = client.put("/api/v1/membership", headers=headers, json=base_payload)
    assert legacy_put.status_code == 200
    assert legacy_put.json()["reminder_night_before_time"] == "21:30"
    assert legacy_put.json()["reminder_same_day_lead_minutes"] == 45

    # Validation errors
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json={**base_payload, "reminder_night_before_time": "24:00"},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json={**base_payload, "reminder_same_day_lead_minutes": -1},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json={**base_payload, "reminder_same_day_lead_minutes": 721},
        ).status_code
        == 422
    )


def test_calendar_ics_exact_valarm_triggers_and_combined_plan_feed(client: TestClient) -> None:
    auth = register_user(client, email="ics_plans@example.com", timezone="Asia/Bangkok")
    headers = auth_headers(auth["access_token"])

    # Configure reminder preferences + 1 recurring weekly session
    initial = client.get("/api/v1/membership", headers=headers).json()
    cfg = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Virgin Active",
            "total_cost": 24000,
            "currency": "THB",
            "start_date": initial["start_date"],
            "end_date": initial["end_date"],
            "target_cost_per_visit": 200,
            "weekly_goal_days": 3,
            "planned_sessions": [
                {
                    "id": "rec-1",
                    "weekday": 2,
                    "venue_type": "gym",
                    "category": "weight_training",
                    "time": "18:00",
                    "location": "EmQuartier",
                }
            ],
            "inactivity_alert_days": 4,
            "rest_mode_until": None,
            "reminder_night_before_time": "20:00",
            "reminder_same_day_lead_minutes": 45,
        },
    )
    assert cfg.status_code == 200

    tomorrow = date.today() + timedelta(days=1)
    in_two_days = date.today() + timedelta(days=2)
    in_three_days = date.today() + timedelta(days=3)
    in_four_days = date.today() + timedelta(days=4)
    old_date = date.today() - timedelta(days=10)

    # 07:00 plan vs 20:00 night-before = exact 660 minutes (11h) -> TRIGGER:-PT660M
    p_both = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": tomorrow.isoformat(),
            "plan_time": "07:00",
            "venue_type": "gym",
            "category": "weight_training",
            "location_name": "EmQuartier",
            "duration_minutes": 90,
            "reminder_mode": "both",
            "note": "Morning lift",
        },
    ).json()

    p_nb = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": in_two_days.isoformat(),
            "plan_time": "07:00",
            "venue_type": "non_gym",
            "category": "running",
            "location_name": "Lumphini Park",
            "reminder_mode": "night_before",
        },
    ).json()

    p_same = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": in_three_days.isoformat(),
            "plan_time": "18:30",
            "venue_type": "gym",
            "category": "swimming",
            "reminder_mode": "same_day",
        },
    ).json()

    p_none = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": in_four_days.isoformat(),
            "plan_time": "12:00",
            "venue_type": "non_gym",
            "category": "outdoor_sport",
            "reminder_mode": "none",
        },
    ).json()

    # Old planned item (< today - 2d) and skipped item should NOT appear in combined plan.ics
    client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": old_date.isoformat(),
            "plan_time": "18:00",
            "venue_type": "gym",
            "category": "cardio",
        },
    )
    p_skipped = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "plan_date": (date.today() + timedelta(days=5)).isoformat(),
            "plan_time": "18:00",
            "venue_type": "gym",
            "category": "class",
        },
    ).json()
    client.patch(
        f"/api/v1/plans/{p_skipped['id']}",
        headers=headers,
        json={"status": "skipped"},
    )

    # 1. Single-event .ics: mode = "both" -> 2 VALARMs (-PT45M and -PT660M), 90 min duration
    ics_both_res = client.get(f"/api/v1/calendar/scheduled/{p_both['id']}.ics", headers=headers)
    assert ics_both_res.status_code == 200
    assert "text/calendar" in ics_both_res.headers["content-type"]
    assert (
        f'filename="mygym-plan-{tomorrow.isoformat()}.ics"'
        in ics_both_res.headers["content-disposition"]
    )
    ics_both = _unfold_ics(ics_both_res.text)
    assert ics_both.count("BEGIN:VEVENT") == 1
    assert ics_both.count("BEGIN:VALARM") == 2
    assert f"DTSTART;TZID=Asia/Bangkok:{tomorrow.strftime('%Y%m%d')}T070000" in ics_both
    assert f"DTEND;TZID=Asia/Bangkok:{tomorrow.strftime('%Y%m%d')}T083000" in ics_both
    assert "SUMMARY:[ในยิม] เวทเทรนนิ่ง - EmQuartier" in ics_both
    assert "TRIGGER:-PT45M" in ics_both
    assert "TRIGGER:-PT660M" in ics_both

    # 2. Single-event .ics: mode = "night_before" -> 1 VALARM (-PT660M), default 60 min duration
    ics_nb = _unfold_ics(
        client.get(f"/api/v1/calendar/scheduled/{p_nb['id']}.ics", headers=headers).text
    )
    assert ics_nb.count("BEGIN:VALARM") == 1
    assert "TRIGGER:-PT660M" in ics_nb
    assert "TRIGGER:-PT45M" not in ics_nb
    assert f"DTSTART;TZID=Asia/Bangkok:{in_two_days.strftime('%Y%m%d')}T070000" in ics_nb
    assert f"DTEND;TZID=Asia/Bangkok:{in_two_days.strftime('%Y%m%d')}T080000" in ics_nb
    assert "SUMMARY:[นอกยิม] วิ่ง - Lumphini Park" in ics_nb

    # 3. Single-event .ics: mode = "same_day" -> 1 VALARM (-PT45M)
    ics_same = _unfold_ics(
        client.get(f"/api/v1/calendar/scheduled/{p_same['id']}.ics", headers=headers).text
    )
    assert ics_same.count("BEGIN:VALARM") == 1
    assert "TRIGGER:-PT45M" in ics_same

    # 4. Single-event .ics: mode = "none" -> 0 VALARMs
    ics_none = _unfold_ics(
        client.get(f"/api/v1/calendar/scheduled/{p_none['id']}.ics", headers=headers).text
    )
    assert ics_none.count("BEGIN:VEVENT") == 1
    assert ics_none.count("BEGIN:VALARM") == 0

    # 5. Direct unit test of build_scheduled_plan_vevent with lead_minutes=0 -> TRIGGER:-PT0M
    zero_lead_plan = ScheduledPlan(
        id="unit-zero",
        user_id="user-1",
        plan_date=date(2026, 6, 20),
        plan_time="07:00",
        venue_type="gym",
        category="weight_training",
        location_name=None,
        duration_minutes=None,
        workout_tags=[],
        note=None,
        reminder_mode="same_day",
        status="planned",
    )
    vevent_zero = _unfold_ics(
        build_scheduled_plan_vevent(
            plan=zero_lead_plan,
            timezone="Asia/Bangkok",
            night_before_time="20:00",
            same_day_lead_minutes=0,
        )
    )
    assert "TRIGGER:-PT0M" in vevent_zero
    assert "SUMMARY:[ในยิม] เวทเทรนนิ่ง" in vevent_zero

    # 6. Combined /api/v1/calendar/plan.ics includes 1 recurring + 4 upcoming planned (excludes old & skipped)
    combined_res = client.get("/api/v1/calendar/plan.ics", headers=headers)
    assert combined_res.status_code == 200
    combined = _unfold_ics(combined_res.text)
    assert combined.count("BEGIN:VEVENT") == 5
    assert "RRULE:FREQ=WEEKLY;BYDAY=WE" in combined
    assert p_both["id"] in combined
    assert p_nb["id"] in combined
    assert p_same["id"] in combined
    assert p_none["id"] in combined
    assert p_skipped["id"] not in combined

    # 7. Export JSON v2 includes scheduled_plans
    backup_res = client.get("/api/v1/export/json", headers=headers)
    assert backup_res.status_code == 200
    backup = backup_res.json()
    assert backup["schema_version"] == 2
    assert len(backup["scheduled_plans"]) == 6
    exported_both = next(item for item in backup["scheduled_plans"] if item["id"] == p_both["id"])
    assert exported_both["membership_name"] == "Virgin Active"
    assert exported_both["reminder_mode"] == "both"
    assert backup["membership"]["reminder_night_before_time"] == "20:00"
    assert backup["membership"]["reminder_same_day_lead_minutes"] == 45


def test_safe_startup_migration_on_pre_v21_database(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify init_db safely upgrades a pre-v2.1 SQLite schema without data loss."""
    db_file = tmp_path / "legacy_v20.db"
    db_url = f"sqlite:///{db_file}"
    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-only-signing-key-with-at-least-32-characters-12345")
    get_settings.cache_clear()

    legacy_engine = create_db_engine(db_url)
    try:
        # 1. Create a v2.0 schema (NO reminder columns on membership_plans, NO scheduled_plans table)
        with legacy_engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE users (
                        id VARCHAR(36) PRIMARY KEY,
                        email VARCHAR(255) NOT NULL UNIQUE,
                        password_hash VARCHAR(255) NOT NULL,
                        display_name VARCHAR(100) NOT NULL,
                        timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Bangkok',
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE gym_memberships (
                        id VARCHAR(36) PRIMARY KEY,
                        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        name VARCHAR(120) NOT NULL,
                        total_cost FLOAT NOT NULL DEFAULT 0.0,
                        currency VARCHAR(10) NOT NULL DEFAULT 'THB',
                        start_date DATE NOT NULL,
                        end_date DATE NOT NULL,
                        target_cost_per_visit FLOAT NULL,
                        locations JSON NOT NULL DEFAULT '[]',
                        default_category VARCHAR(32) NULL,
                        is_active BOOLEAN NOT NULL DEFAULT 1,
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE membership_plans (
                        id VARCHAR(36) PRIMARY KEY,
                        user_id VARCHAR(36) NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
                        is_gym_member BOOLEAN NOT NULL DEFAULT 1,
                        gym_name VARCHAR(120) NOT NULL DEFAULT 'My Gym',
                        total_cost FLOAT NOT NULL DEFAULT 18000.0,
                        currency VARCHAR(10) NOT NULL DEFAULT 'THB',
                        start_date DATE NOT NULL,
                        end_date DATE NOT NULL,
                        target_cost_per_visit FLOAT NULL,
                        weekly_goal_days INTEGER NOT NULL DEFAULT 3,
                        planned_sessions JSON NOT NULL DEFAULT '[]',
                        inactivity_alert_days INTEGER NOT NULL DEFAULT 4,
                        rest_mode_until DATE NULL,
                        saved_locations JSON NOT NULL DEFAULT '[]',
                        favorites JSON NOT NULL DEFAULT '[]',
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE checkins (
                        id VARCHAR(36) PRIMARY KEY,
                        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        membership_id VARCHAR(36) NULL REFERENCES gym_memberships(id) ON DELETE SET NULL,
                        client_uuid VARCHAR(64) NOT NULL,
                        checkin_date DATE NOT NULL,
                        venue_type VARCHAR(20) NOT NULL DEFAULT 'gym',
                        category VARCHAR(32) NOT NULL DEFAULT 'weight_training',
                        location_name VARCHAR(120) NULL,
                        workout_tags JSON NOT NULL DEFAULT '[]',
                        duration_minutes INTEGER NULL,
                        note TEXT NULL,
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL
                    )
                    """
                )
            )

            now_iso = datetime.now(UTC).isoformat()
            conn.execute(
                text(
                    """
                    INSERT INTO users (id, email, password_hash, display_name, timezone, created_at, updated_at)
                    VALUES ('u-v20', 'v20@example.com', 'hash', 'Legacy V20', 'Asia/Bangkok', :now, :now)
                    """
                ),
                {"now": now_iso},
            )
            conn.execute(
                text(
                    """
                    INSERT INTO membership_plans (
                        id, user_id, is_gym_member, gym_name, total_cost, currency,
                        start_date, end_date, target_cost_per_visit, weekly_goal_days,
                        planned_sessions, inactivity_alert_days, rest_mode_until,
                        saved_locations, favorites, created_at, updated_at
                    ) VALUES (
                        'mp-v20', 'u-v20', 1, 'Old Gym V20', 15000.0, 'THB',
                        '2026-01-01', '2026-12-31', 150.0, 3,
                        '[]', 4, NULL, '["Home"]', '[]', :now, :now
                    )
                    """
                ),
                {"now": now_iso},
            )

        # 2. Run init_db twice (must be idempotent and non-destructive)
        init_db(legacy_engine)
        init_db(legacy_engine)

        # 3. Inspect schema and verify preserved data + default values
        inspector = inspect(legacy_engine)
        assert "scheduled_plans" in inspector.get_table_names()
        sp_indexes = {idx["name"] for idx in inspector.get_indexes("scheduled_plans")}
        assert "ix_scheduled_plans_user_date_status" in sp_indexes

        plan_cols = {col["name"] for col in inspector.get_columns("membership_plans")}
        assert "reminder_night_before_time" in plan_cols
        assert "reminder_same_day_lead_minutes" in plan_cols

        with legacy_engine.connect() as conn:
            row = conn.execute(
                text(
                    "SELECT gym_name, reminder_night_before_time, reminder_same_day_lead_minutes "
                    "FROM membership_plans WHERE id = 'mp-v20'"
                )
            ).one()
            assert row[0] == "Old Gym V20"
            assert row[1] == "20:00"
            assert row[2] == 60

        # 4. Verify upgraded DB works end-to-end with FastAPI app
        TestingSessionLocal = sessionmaker(
            bind=legacy_engine,
            autocommit=False,
            autoflush=False,
            expire_on_commit=False,
        )
        session: Session = TestingSessionLocal()
        try:
            app = create_app(db_engine=legacy_engine)

            def _override_get_db():
                yield session

            app.dependency_overrides[get_db] = _override_get_db
            with TestClient(app) as tc:
                auth = register_user(tc, email="new_after_mig@example.com")
                headers = auth_headers(auth["access_token"])
                created = tc.post(
                    "/api/v1/plans",
                    headers=headers,
                    json={"plan_date": "2026-10-10", "plan_time": "07:30"},
                )
                assert created.status_code == 201
                assert created.json()["status"] == "planned"
        finally:
            session.close()
    finally:
        legacy_engine.dispose()
        get_settings.cache_clear()
