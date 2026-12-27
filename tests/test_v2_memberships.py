"""Comprehensive tests for MyGym Diary v2: multi-membership, favorites, locations, ROI, exports, and migrations."""

from __future__ import annotations

import csv
import io
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings
from app.database import create_db_engine, get_db, init_db
from app.main import create_app
from app.models import User
from app.security import create_access_token, hash_password
from app.services.analytics import compute_analytics_summary
from tests.conftest import auth_headers, register_user


def test_multi_membership_crud_ordering_validation_and_idor(client: TestClient) -> None:
    user_a = register_user(client, email="multi-a@example.com", display_name="Alice")
    user_b = register_user(client, email="multi-b@example.com", display_name="Bob")
    headers_a = auth_headers(user_a["access_token"])
    headers_b = auth_headers(user_b["access_token"])

    # Unauthenticated access rejected
    assert client.get("/api/v1/memberships").status_code == 401

    # Alice creates an inactive membership first, then two active memberships
    m_inactive = client.post(
        "/api/v1/memberships",
        headers=headers_a,
        json={
            "name": "Old Gym 2025",
            "total_cost": 12000,
            "currency": "THB",
            "start_date": "2025-01-01",
            "end_date": "2025-12-31",
            "target_cost_per_visit": 150,
            "locations": ["Branch Old"],
            "default_category": "weight_training",
            "is_active": False,
        },
    )
    assert m_inactive.status_code == 201, m_inactive.text

    m_primary = client.post(
        "/api/v1/memberships",
        headers=headers_a,
        json={
            "name": "Virgin Active",
            "total_cost": 24000,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": 200,
            "locations": ["EmQuartier", "emquartier", " Siam Discovery ", ""],
            "default_category": "weight_training",
            "is_active": True,
        },
    )
    assert m_primary.status_code == 201, m_primary.text
    primary_body = m_primary.json()
    assert primary_body["locations"] == ["EmQuartier", "Siam Discovery"]
    assert primary_body["default_category"] == "weight_training"

    m_second = client.post(
        "/api/v1/memberships",
        headers=headers_a,
        json={
            "name": "Stonegoat Climbing",
            "total_cost": 9000,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-06-30",
            "target_cost_per_visit": 300,
            "locations": ["Phra Khanong"],
            "default_category": "climbing",
            "is_active": True,
        },
    )
    assert m_second.status_code == 201, m_second.text

    # Listing orders active memberships first (created_at ASC), then inactive
    listed = client.get("/api/v1/memberships", headers=headers_a)
    assert listed.status_code == 200
    names = [m["name"] for m in listed.json()]
    assert names == ["Virgin Active", "Stonegoat Climbing", "Old Gym 2025"]

    # Legacy GET /api/v1/membership mirrors primary active membership and includes memberships[]
    plan_res = client.get("/api/v1/membership", headers=headers_a)
    assert plan_res.status_code == 200
    plan_body = plan_res.json()
    assert plan_body["is_gym_member"] is True
    assert plan_body["gym_name"] == "Virgin Active"
    assert plan_body["total_cost"] == 24000.0
    assert len(plan_body["memberships"]) == 3

    # PATCH updates primary active membership and syncs legacy MembershipPlan mirror
    patch_res = client.patch(
        f"/api/v1/memberships/{primary_body['id']}",
        headers=headers_a,
        json={
            "name": "Virgin Active VIP",
            "total_cost": 26000,
            "locations": ["EmQuartier", "One Bangkok", "one bangkok"],
            "default_category": "swimming",
        },
    )
    assert patch_res.status_code == 200, patch_res.text
    patched = patch_res.json()
    assert patched["name"] == "Virgin Active VIP"
    assert patched["total_cost"] == 26000.0
    assert patched["locations"] == ["EmQuartier", "One Bangkok"]
    assert patched["default_category"] == "swimming"

    mirrored = client.get("/api/v1/membership", headers=headers_a).json()
    assert mirrored["gym_name"] == "Virgin Active VIP"
    assert mirrored["total_cost"] == 26000.0

    # Validation failures (422): reversed dates, NaN/Inf, >50 locations, location >120 chars, null non-nullable
    assert (
        client.post(
            "/api/v1/memberships",
            headers=headers_a,
            json={
                "name": "Bad Dates",
                "total_cost": 1000,
                "start_date": "2026-06-01",
                "end_date": "2026-05-01",
            },
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/api/v1/memberships/{primary_body['id']}",
            headers=headers_a,
            json={"end_date": "2025-12-01"},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/api/v1/memberships/{primary_body['id']}",
            headers=headers_a,
            json={"name": None},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/memberships",
            headers=headers_a,
            json={
                "name": "Too Many Locs",
                "total_cost": 1000,
                "start_date": "2026-01-01",
                "end_date": "2026-12-31",
                "locations": [f"Loc {i}" for i in range(51)],
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/memberships",
            headers=headers_a,
            json={
                "name": "Long Loc",
                "total_cost": 1000,
                "start_date": "2026-01-01",
                "end_date": "2026-12-31",
                "locations": ["A" * 121],
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/memberships",
            headers={**headers_a, "Content-Type": "application/json"},
            content=(
                '{"name":"NaN Gym","total_cost":NaN,"currency":"THB",'
                '"start_date":"2026-01-01","end_date":"2026-12-31"}'
            ),
        ).status_code
        == 422
    )

    # Strict IDOR protection: Bob cannot edit, delete, or check in using Alice's membership_id
    alice_mid = primary_body["id"]
    assert (
        client.patch(
            f"/api/v1/memberships/{alice_mid}",
            headers=headers_b,
            json={"name": "Stolen Gym"},
        ).status_code
        == 404
    )
    assert (
        client.delete(f"/api/v1/memberships/{alice_mid}", headers=headers_b).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers_b,
            json={
                "venue_type": "gym",
                "membership_id": alice_mid,
                "category": "weight_training",
            },
        ).status_code
        == 404
    )

    # Bob creates his own check-in and tries to PATCH it with Alice's membership_id -> 404
    bob_checkin = client.post(
        "/api/v1/checkins",
        headers=headers_b,
        json={"venue_type": "gym", "category": "weight_training"},
    )
    assert bob_checkin.status_code == 201
    assert (
        client.patch(
            f"/api/v1/checkins/{bob_checkin.json()['id']}",
            headers=headers_b,
            json={"membership_id": alice_mid},
        ).status_code
        == 404
    )

    # Bob tries to save a FavoritePreset referencing Alice's membership_id -> 404
    bob_plan = client.get("/api/v1/membership", headers=headers_b).json()
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers_b,
            json={
                "is_gym_member": True,
                "gym_name": bob_plan["gym_name"],
                "total_cost": bob_plan["total_cost"],
                "currency": bob_plan["currency"],
                "start_date": bob_plan["start_date"],
                "end_date": bob_plan["end_date"],
                "target_cost_per_visit": bob_plan["target_cost_per_visit"],
                "weekly_goal_days": bob_plan["weekly_goal_days"],
                "planned_sessions": [],
                "inactivity_alert_days": bob_plan["inactivity_alert_days"],
                "rest_mode_until": None,
                "favorites": [
                    {
                        "id": "idor-fav",
                        "label": "Hack Alice Gym",
                        "venue_type": "gym",
                        "membership_id": alice_mid,
                        "category": "weight_training",
                    }
                ],
            },
        ).status_code
        == 404
    )


def test_independent_per_membership_roi_and_non_gym_isolation(
    client: TestClient,
    db_session: Session,
) -> None:
    auth = register_user(client, email="multiroi@example.com")
    headers = auth_headers(auth["access_token"])

    gym_a = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": "Gym A",
            "total_cost": 24000,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": 200,
            "locations": ["Silom", "Asoke"],
            "default_category": "weight_training",
            "is_active": True,
        },
    ).json()

    climb_b = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": "Climbing Pass B",
            "total_cost": 9000,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": 300,
            "locations": ["Urban Playground"],
            "default_category": "climbing",
            "is_active": True,
        },
    ).json()

    # 2 visits for Gym A (1 explicit, 1 defaulting to primary active membership)
    r1 = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-02-01",
            "venue_type": "gym",
            "membership_id": gym_a["id"],
            "category": "weight_training",
            "location_name": "Silom",
        },
    )
    assert r1.status_code == 201
    assert r1.json()["membership_id"] == gym_a["id"]
    assert r1.json()["membership_name"] == "Gym A"

    r2 = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-02-05",
            "venue_type": "gym",
            "category": "cardio",
            "location_name": "Asoke",
        },
    )
    assert r2.status_code == 201
    assert r2.json()["membership_id"] == gym_a["id"]
    assert r2.json()["membership_name"] == "Gym A"

    # 1 out-of-period visit for Gym A (must NOT count toward Gym A ROI)
    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers,
            json={
                "checkin_date": "2025-12-15",
                "venue_type": "gym",
                "membership_id": gym_a["id"],
                "category": "weight_training",
            },
        ).status_code
        == 201
    )

    # 3 visits for Climbing Pass B
    for d in ["2026-02-02", "2026-02-06", "2026-02-10"]:
        rc = client.post(
            "/api/v1/checkins",
            headers=headers,
            json={
                "checkin_date": d,
                "venue_type": "gym",
                "membership_id": climb_b["id"],
                "category": "climbing",
                "location_name": "Urban Playground",
            },
        )
        assert rc.status_code == 201
        assert rc.json()["membership_id"] == climb_b["id"]
        assert rc.json()["membership_name"] == "Climbing Pass B"

    # 2 Non-Gym park runs (even passing membership_id must force it to None!)
    ng = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-02-08",
            "venue_type": "non_gym",
            "membership_id": gym_a["id"],
            "category": "running",
            "location_name": "Lumphini Park",
        },
    )
    assert ng.status_code == 201
    assert ng.json()["membership_id"] is None
    assert ng.json()["membership_name"] is None

    # Filter GET /api/v1/checkins?membership_id=...
    gym_a_list = client.get(
        f"/api/v1/checkins?membership_id={gym_a['id']}", headers=headers
    ).json()
    assert len(gym_a_list) == 3  # 2 in-period + 1 out-of-period
    assert all(c["membership_name"] == "Gym A" for c in gym_a_list)

    climb_b_list = client.get(
        f"/api/v1/checkins?membership_id={climb_b['id']}", headers=headers
    ).json()
    assert len(climb_b_list) == 3
    assert all(c["membership_name"] == "Climbing Pass B" for c in climb_b_list)

    # Verify Analytics per-membership ROI
    user = db_session.scalar(select(User).where(User.email == "multiroi@example.com"))
    assert user is not None
    summary = compute_analytics_summary(db=db_session, user=user, as_of_date=date(2026, 2, 15))

    assert len(summary.memberships_roi) == 2
    roi_by_name = {m.name: m for m in summary.memberships_roi}

    roi_a = roi_by_name["Gym A"]
    assert roi_a.gym_visits_in_period == 2
    assert roi_a.current_cost_per_visit == 12000.0  # 24000 / 2
    assert roi_a.next_visit_cost_per_visit == 8000.0  # 24000 / 3
    assert roi_a.savings_on_next_visit == 4000.0
    assert roi_a.locations == ["Silom", "Asoke"]
    assert roi_a.default_category == "weight_training"
    assert len(roi_a.monthly_trend) == 12
    assert roi_a.monthly_trend[-1].cumulative_gym_visits == 2
    assert roi_a.monthly_trend[-1].cumulative_cost_per_visit == 12000.0

    roi_b = roi_by_name["Climbing Pass B"]
    assert roi_b.gym_visits_in_period == 3
    assert roi_b.current_cost_per_visit == 3000.0  # 9000 / 3
    assert roi_b.next_visit_cost_per_visit == 2250.0  # 9000 / 4
    assert roi_b.savings_on_next_visit == 750.0
    assert roi_b.locations == ["Urban Playground"]
    assert roi_b.default_category == "climbing"
    assert len(roi_b.monthly_trend) == 12
    assert roi_b.monthly_trend[-1].cumulative_gym_visits == 3
    assert roi_b.monthly_trend[-1].cumulative_cost_per_visit == 3000.0

    # Top-level membership_roi matches primary active membership (Gym A)
    assert summary.membership_roi.gym_name == "Gym A"
    assert summary.membership_roi.gym_visits_in_period == 2
    assert summary.membership_roi.current_cost_per_visit == 12000.0

    # Overall stats counts all 7 workouts across both memberships + non-gym
    assert summary.overall_stats.total_workouts == 7
    assert summary.overall_stats.gym_workouts == 6
    assert summary.overall_stats.non_gym_workouts == 1

    # Also verify HTTP /api/v1/analytics/summary includes memberships_roi
    api_summary = client.get("/api/v1/analytics/summary", headers=headers)
    assert api_summary.status_code == 200
    assert len(api_summary.json()["memberships_roi"]) == 2


def test_delete_membership_preserves_checkins_and_updates_plan_state(client: TestClient) -> None:
    auth = register_user(client, email="delmem@example.com")
    headers = auth_headers(auth["access_token"])

    m1 = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": "Gym Alpha",
            "total_cost": 15000,
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "is_active": True,
        },
    ).json()
    m2 = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": "Gym Beta",
            "total_cost": 10000,
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "is_active": True,
        },
    ).json()

    # Save a favorite referencing m1
    plan = client.get("/api/v1/membership", headers=headers).json()
    client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": plan["gym_name"],
            "total_cost": plan["total_cost"],
            "currency": plan["currency"],
            "start_date": plan["start_date"],
            "end_date": plan["end_date"],
            "target_cost_per_visit": plan["target_cost_per_visit"],
            "weekly_goal_days": plan["weekly_goal_days"],
            "planned_sessions": [],
            "inactivity_alert_days": plan["inactivity_alert_days"],
            "rest_mode_until": None,
            "favorites": [
                {
                    "id": "fav-alpha",
                    "label": "Alpha Push",
                    "venue_type": "gym",
                    "membership_id": m1["id"],
                    "category": "weight_training",
                    "duration_minutes": 60,
                }
            ],
        },
    )

    # Create check-ins linked to m1
    c1 = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-03-01",
            "venue_type": "gym",
            "membership_id": m1["id"],
            "category": "weight_training",
            "note": "Keep this history!",
        },
    )
    assert c1.status_code == 201
    c1_id = c1.json()["id"]

    # Delete m1 -> 204
    del_res = client.delete(f"/api/v1/memberships/{m1['id']}", headers=headers)
    assert del_res.status_code == 204

    # Check-in still exists, with membership_id=None and membership_name=None
    checkins = client.get("/api/v1/checkins", headers=headers).json()
    assert len(checkins) == 1
    assert checkins[0]["id"] == c1_id
    assert checkins[0]["membership_id"] is None
    assert checkins[0]["membership_name"] is None
    assert checkins[0]["note"] == "Keep this history!"

    # Plan mirror switched to m2, and favorite's stale membership_id cleared
    updated_plan = client.get("/api/v1/membership", headers=headers).json()
    assert updated_plan["is_gym_member"] is True
    assert updated_plan["gym_name"] == "Gym Beta"
    assert updated_plan["favorites"][0]["membership_id"] is None

    # Delete last remaining membership m2 -> plan.is_gym_member becomes False & no ghost recreated
    assert client.delete(f"/api/v1/memberships/{m2['id']}", headers=headers).status_code == 204
    assert client.get("/api/v1/memberships", headers=headers).json() == []
    final_plan = client.get("/api/v1/membership", headers=headers).json()
    assert final_plan["is_gym_member"] is False
    assert final_plan["memberships"] == []


def test_saved_locations_favorites_validation_and_legacy_preserve(client: TestClient) -> None:
    auth = register_user(client, email="favs@example.com")
    headers = auth_headers(auth["access_token"])

    gym = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": "Jetts 24h",
            "total_cost": 18000,
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "locations": ["Asoke", "Sathorn"],
        },
    ).json()

    base_plan = {
        "is_gym_member": True,
        "gym_name": "Jetts 24h",
        "total_cost": 18000,
        "currency": "THB",
        "start_date": "2026-01-01",
        "end_date": "2026-12-31",
        "target_cost_per_visit": 150,
        "weekly_goal_days": 4,
        "planned_sessions": [],
        "inactivity_alert_days": 4,
        "rest_mode_until": None,
    }

    # Save saved_locations (with dedupe) and favorites (non_gym forces membership_id=None)
    res = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            **base_plan,
            "saved_locations": ["Lumphini Park", "lumphini park", " Benjakitti Park ", ""],
            "favorites": [
                {
                    "id": "gym-push-60",
                    "label": "Upper Body 60m",
                    "venue_type": "gym",
                    "membership_id": gym["id"],
                    "category": "weight_training",
                    "location_name": "Asoke",
                    "duration_minutes": 60,
                    "workout_tags": ["Push", "push", "Bench"],
                    "note": "Heavy day",
                },
                {
                    "id": "park-run-30",
                    "label": "Morning Park 5K",
                    "venue_type": "non_gym",
                    "membership_id": gym["id"],  # Must be forced to None!
                    "category": "running",
                    "location_name": "Lumphini Park",
                    "duration_minutes": 30,
                    "workout_tags": ["Zone 2"],
                },
            ],
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["saved_locations"] == ["Lumphini Park", "Benjakitti Park"]
    assert len(body["favorites"]) == 2
    assert body["favorites"][0]["membership_id"] == gym["id"]
    assert body["favorites"][0]["workout_tags"] == ["Push", "Bench"]
    assert body["favorites"][1]["venue_type"] == "non_gym"
    assert body["favorites"][1]["membership_id"] is None

    # Legacy PUT without saved_locations / favorites preserves existing values
    legacy_put = client.put("/api/v1/membership", headers=headers, json={**base_plan, "weekly_goal_days": 5})
    assert legacy_put.status_code == 200
    assert legacy_put.json()["weekly_goal_days"] == 5
    assert legacy_put.json()["saved_locations"] == ["Lumphini Park", "Benjakitti Park"]
    assert len(legacy_put.json()["favorites"]) == 2

    # Invalid favorite id pattern, invalid duration, >30 favorites rejected with 422
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json={
                **base_plan,
                "favorites": [
                    {
                        "id": "bad id!",
                        "label": "Bad",
                        "venue_type": "non_gym",
                        "category": "running",
                    }
                ],
            },
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json={
                **base_plan,
                "favorites": [
                    {
                        "id": "bad-dur",
                        "label": "Too Long",
                        "venue_type": "non_gym",
                        "category": "running",
                        "duration_minutes": 1441,
                    }
                ],
            },
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json={
                **base_plan,
                "favorites": [
                    {
                        "id": f"fav-{i}",
                        "label": f"Preset {i}",
                        "venue_type": "non_gym",
                        "category": "running",
                    }
                    for i in range(31)
                ],
            },
        ).status_code
        == 422
    )


def test_export_v2_json_and_csv_membership_name_formula_sanitization(client: TestClient) -> None:
    auth = register_user(client, email="exportv2@example.com", display_name="Export V2")
    headers = auth_headers(auth["access_token"])

    evil_gym = client.post(
        "/api/v1/memberships",
        headers=headers,
        json={
            "name": '=CMD("calc")',
            "total_cost": 15000,
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "locations": ["Branch 1"],
        },
    ).json()

    plan = client.get("/api/v1/membership", headers=headers).json()
    client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": plan["gym_name"],
            "total_cost": plan["total_cost"],
            "currency": plan["currency"],
            "start_date": plan["start_date"],
            "end_date": plan["end_date"],
            "target_cost_per_visit": plan["target_cost_per_visit"],
            "weekly_goal_days": plan["weekly_goal_days"],
            "planned_sessions": [],
            "inactivity_alert_days": plan["inactivity_alert_days"],
            "rest_mode_until": None,
            "saved_locations": ["Home Gym"],
            "favorites": [
                {
                    "id": "f1",
                    "label": "Quick Run",
                    "venue_type": "non_gym",
                    "category": "running",
                    "duration_minutes": 30,
                }
            ],
        },
    )

    client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-06-15",
            "venue_type": "gym",
            "membership_id": evil_gym["id"],
            "category": "weight_training",
            "location_name": "Branch 1",
        },
    )
    client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-06-14",
            "venue_type": "non_gym",
            "category": "running",
            "location_name": "Home Gym",
        },
    )

    # JSON v2 export
    json_res = client.get("/api/v1/export/json", headers=headers)
    assert json_res.status_code == 200
    backup = json_res.json()
    assert backup["schema_version"] == 2
    assert len(backup["memberships"]) == 1
    assert backup["memberships"][0]["id"] == evil_gym["id"]
    assert backup["saved_locations"] == ["Home Gym"]
    assert len(backup["favorites"]) == 1
    assert backup["favorites"][0]["id"] == "f1"
    assert len(backup["checkins"]) == 2
    assert backup["checkins"][0]["membership_id"] == evil_gym["id"]
    assert backup["checkins"][0]["membership_name"] == '=CMD("calc")'
    assert backup["checkins"][1]["membership_id"] is None
    assert backup["checkins"][1]["membership_name"] is None

    # CSV export includes membership_name sanitized against formula injection
    csv_res = client.get("/api/v1/export/csv", headers=headers)
    assert csv_res.status_code == 200
    rows = list(csv.DictReader(io.StringIO(csv_res.content.decode("utf-8-sig"))))
    assert len(rows) == 2
    assert "membership_name" in rows[0]
    assert rows[0]["membership_name"] == '\'=CMD("calc")'
    assert rows[1]["membership_name"] == ""


def test_safe_startup_migration_on_legacy_v1_database(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify init_db safely upgrades a pre-existing v1 SQLite schema without losing any data."""
    db_file = tmp_path / "legacy_v1.db"
    db_url = f"sqlite:///{db_file}"
    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-only-signing-key-with-at-least-32-characters-12345")
    get_settings.cache_clear()

    legacy_engine = create_db_engine(db_url)
    try:
        # 1. Create authentic v1 schema (NO gym_memberships, NO saved_locations/favorites, NO checkins.membership_id)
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
                    CREATE TABLE membership_plans (
                        id VARCHAR(36) PRIMARY KEY,
                        user_id VARCHAR(36) NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
                        is_gym_member BOOLEAN NOT NULL DEFAULT 1,
                        gym_name VARCHAR(120) NOT NULL DEFAULT 'My Gym',
                        total_cost FLOAT NOT NULL DEFAULT 18000.0,
                        currency VARCHAR(10) NOT NULL DEFAULT 'THB',
                        start_date DATE NOT NULL,
                        end_date DATE NOT NULL,
                        target_cost_per_visit FLOAT,
                        weekly_goal_days INTEGER NOT NULL DEFAULT 3,
                        planned_sessions JSON NOT NULL DEFAULT '[]',
                        inactivity_alert_days INTEGER NOT NULL DEFAULT 4,
                        rest_mode_until DATE,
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
                        client_uuid VARCHAR(64) NOT NULL,
                        checkin_date DATE NOT NULL,
                        venue_type VARCHAR(20) NOT NULL DEFAULT 'gym',
                        category VARCHAR(32) NOT NULL DEFAULT 'weight_training',
                        location_name VARCHAR(120),
                        workout_tags JSON NOT NULL DEFAULT '[]',
                        duration_minutes INTEGER,
                        note TEXT,
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL
                    )
                    """
                )
            )

            # Seed existing v1 user, plan, and check-ins
            pw_hash = hash_password("LegacyPass123!")
            now_iso = "2026-01-15 10:00:00"
            conn.execute(
                text(
                    "INSERT INTO users (id, email, password_hash, display_name, timezone, created_at, updated_at) "
                    "VALUES ('u-v1', 'v1@example.com', :pw, 'V1 User', 'Asia/Bangkok', :ts, :ts)"
                ),
                {"pw": pw_hash, "ts": now_iso},
            )
            conn.execute(
                text(
                    "INSERT INTO membership_plans "
                    "(id, user_id, is_gym_member, gym_name, total_cost, currency, start_date, end_date, "
                    "target_cost_per_visit, weekly_goal_days, planned_sessions, inactivity_alert_days, "
                    "rest_mode_until, created_at, updated_at) "
                    "VALUES ('p-v1', 'u-v1', 1, 'Legacy Jetts', 16000.0, 'THB', '2026-01-01', '2026-12-31', "
                    "160.0, 3, '[]', 4, NULL, :ts, :ts)"
                ),
                {"ts": now_iso},
            )
            conn.execute(
                text(
                    "INSERT INTO checkins "
                    "(id, user_id, client_uuid, checkin_date, venue_type, category, location_name, "
                    "workout_tags, duration_minutes, note, created_at, updated_at) "
                    "VALUES "
                    "('c-gym', 'u-v1', 'uuid-gym-1', '2026-02-01', 'gym', 'weight_training', 'Jetts Asoke', '[]', 50, 'V1 gym', :ts, :ts), "
                    "('c-ng', 'u-v1', 'uuid-ng-1', '2026-02-02', 'non_gym', 'running', 'Park', '[]', 30, 'V1 park', :ts, :ts)"
                ),
                {"ts": now_iso},
            )

        # 2. Run init_db twice to verify safe + idempotent migration
        init_db(legacy_engine)
        init_db(legacy_engine)

        insp = inspect(legacy_engine)
        assert "gym_memberships" in insp.get_table_names()
        plan_cols = {c["name"] for c in insp.get_columns("membership_plans")}
        assert {"saved_locations", "favorites"}.issubset(plan_cols)
        checkin_cols = {c["name"] for c in insp.get_columns("checkins")}
        assert "membership_id" in checkin_cols

        # 3. Boot FastAPI app on migrated DB and verify auto-migration links legacy gym check-in!
        TestingSession = sessionmaker(
            bind=legacy_engine, autocommit=False, autoflush=False, expire_on_commit=False
        )
        app = create_app(db_engine=legacy_engine)

        def _override_db():
            db = TestingSession()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = _override_db
        token = create_access_token("u-v1")
        headers = auth_headers(token)

        with TestClient(app) as tc:
            mems = tc.get("/api/v1/memberships", headers=headers)
            assert mems.status_code == 200
            mems_data = mems.json()
            assert len(mems_data) == 1
            migrated_id = mems_data[0]["id"]
            assert mems_data[0]["name"] == "Legacy Jetts"
            assert mems_data[0]["total_cost"] == 16000.0

            checkins_res = tc.get("/api/v1/checkins", headers=headers)
            assert checkins_res.status_code == 200
            by_id = {c["id"]: c for c in checkins_res.json()}
            assert by_id["c-gym"]["membership_id"] == migrated_id
            assert by_id["c-gym"]["membership_name"] == "Legacy Jetts"
            assert by_id["c-ng"]["membership_id"] is None
            assert by_id["c-ng"]["membership_name"] is None

            plan_data = tc.get("/api/v1/membership", headers=headers).json()
            assert plan_data["saved_locations"] == []
            assert plan_data["favorites"] == []
            assert len(plan_data["memberships"]) == 1
    finally:
        legacy_engine.dispose()
        get_settings.cache_clear()
