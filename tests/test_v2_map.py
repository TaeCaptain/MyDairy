"""Tests for v2.2 Workout Locations Map, Location Pins, Check-In Coordinates, Exports & Migration."""

from __future__ import annotations

import csv
import io
import json
from datetime import UTC, datetime
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session, sessionmaker

from app.database import create_db_engine, get_db, init_db
from app.main import CONTENT_SECURITY_POLICY, create_app
from tests.conftest import auth_headers, register_user


def _membership_payload(**overrides: object) -> dict:
    base: dict = {
        "is_gym_member": True,
        "gym_name": "Fitness First Silom",
        "total_cost": 18000,
        "currency": "THB",
        "start_date": "2026-01-01",
        "end_date": "2026-12-31",
        "target_cost_per_visit": 150,
        "weekly_goal_days": 3,
        "planned_sessions": [],
        "inactivity_alert_days": 4,
        "rest_mode_until": None,
    }
    base.update(overrides)
    return base


def test_membership_location_pins_dedup_validation_and_preserve(client: TestClient) -> None:
    auth = register_user(client, email="pins@example.com")
    headers = auth_headers(auth["access_token"])

    # Default membership starts with empty location_pins
    initial = client.get("/api/v1/membership", headers=headers)
    assert initial.status_code == 200
    assert initial.json()["location_pins"] == []

    # Save pins with whitespace and case-insensitive duplicates (keeps first)
    put_res = client.put(
        "/api/v1/membership",
        headers=headers,
        json=_membership_payload(
            location_pins=[
                {
                    "name": "  Fitness First Silom  ",
                    "latitude": 13.7291,
                    "longitude": 100.5349,
                    "address": "  Silom Complex, Bangkok  ",
                },
                {
                    "name": "fitness first silom",
                    "latitude": 13.9999,
                    "longitude": 100.9999,
                    "address": "Duplicate Should Be Dropped",
                },
                {
                    "name": "Lumphini Park",
                    "latitude": 13.7307,
                    "longitude": 100.5418,
                    "address": "   ",
                },
            ]
        ),
    )
    assert put_res.status_code == 200, put_res.text
    pins = put_res.json()["location_pins"]
    assert len(pins) == 2
    assert pins[0] == {
        "name": "Fitness First Silom",
        "latitude": 13.7291,
        "longitude": 100.5349,
        "address": "Silom Complex, Bangkok",
    }
    assert pins[1] == {
        "name": "Lumphini Park",
        "latitude": 13.7307,
        "longitude": 100.5418,
        "address": None,
    }

    # Omitting location_pins on PUT preserves existing pins
    preserve_res = client.put(
        "/api/v1/membership",
        headers=headers,
        json=_membership_payload(weekly_goal_days=4),
    )
    assert preserve_res.status_code == 200
    assert len(preserve_res.json()["location_pins"]) == 2
    assert preserve_res.json()["weekly_goal_days"] == 4

    # Invalid pins rejected with 422
    invalid_cases = [
        [{"name": "   ", "latitude": 13.7, "longitude": 100.5}],
        [{"name": "North Pole+", "latitude": 90.01, "longitude": 100.5}],
        [{"name": "South Pole-", "latitude": -90.01, "longitude": 100.5}],
        [{"name": "East+", "latitude": 13.7, "longitude": 180.01}],
        [{"name": "West-", "latitude": 13.7, "longitude": -180.01}],
        [
            {"name": f"Pin {i}", "latitude": 13.7, "longitude": 100.5}
            for i in range(101)
        ],
    ]
    for bad_pins in invalid_cases:
        bad_res = client.put(
            "/api/v1/membership",
            headers=headers,
            json=_membership_payload(location_pins=bad_pins),
        )
        assert bad_res.status_code == 422, bad_res.text

    # Non-finite float (NaN / Infinity) rejected cleanly with 422 (never 500)
    raw_nan_payload = json.dumps(_membership_payload()).rstrip("}") + (
        ', "location_pins": [{"name": "NaN Gym", "latitude": NaN, "longitude": 100.5}]}'
    )
    nan_res = client.put(
        "/api/v1/membership",
        headers={**headers, "Content-Type": "application/json"},
        content=raw_nan_payload.encode("utf-8"),
    )
    assert nan_res.status_code == 422

    # Explicit empty list clears pins
    clear_res = client.put(
        "/api/v1/membership",
        headers=headers,
        json=_membership_payload(location_pins=[]),
    )
    assert clear_res.status_code == 200
    assert clear_res.json()["location_pins"] == []


def test_checkin_coordinates_create_patch_and_validation(client: TestClient) -> None:
    auth = register_user(client, email="coords@example.com")
    headers = auth_headers(auth["access_token"])

    # Create with valid coordinates (including negative boundary)
    created = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-07-01",
            "venue_type": "non_gym",
            "category": "running",
            "location_name": "Sydney Harbour",
            "latitude": -33.8688,
            "longitude": 151.2093,
        },
    )
    assert created.status_code == 201, created.text
    c_data = created.json()
    assert c_data["latitude"] == -33.8688
    assert c_data["longitude"] == 151.2093
    checkin_id = c_data["id"]

    # Create without coordinates -> both None
    no_coords = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-07-02",
            "venue_type": "gym",
            "category": "weight_training",
        },
    )
    assert no_coords.status_code == 201
    assert no_coords.json()["latitude"] is None
    assert no_coords.json()["longitude"] is None

    # Reject partial lat-only / lng-only and out-of-range coordinates on POST
    bad_creates = [
        {"venue_type": "gym", "category": "running", "latitude": 13.73},
        {"venue_type": "gym", "category": "running", "longitude": 100.54},
        {"venue_type": "gym", "category": "running", "latitude": 13.73, "longitude": None},
        {"venue_type": "gym", "category": "running", "latitude": None, "longitude": 100.54},
        {"venue_type": "gym", "category": "running", "latitude": 95.0, "longitude": 100.54},
        {"venue_type": "gym", "category": "running", "latitude": -95.0, "longitude": 100.54},
        {"venue_type": "gym", "category": "running", "latitude": 13.73, "longitude": 185.0},
        {"venue_type": "gym", "category": "running", "latitude": 13.73, "longitude": -185.0},
    ]
    for bad in bad_creates:
        res = client.post("/api/v1/checkins", headers=headers, json=bad)
        assert res.status_code == 422, f"Expected 422 for {bad}: {res.text}"

    # Reject NaN / Infinity / -Infinity cleanly with 422
    for raw_body in (
        b'{"venue_type": "gym", "category": "running", "latitude": NaN, "longitude": 100.5}',
        b'{"venue_type": "gym", "category": "running", "latitude": 13.7, "longitude": Infinity}',
        b'{"venue_type": "gym", "category": "running", "latitude": -Infinity, "longitude": 100.5}',
    ):
        res = client.post(
            "/api/v1/checkins",
            headers={**headers, "Content-Type": "application/json"},
            content=raw_body,
        )
        assert res.status_code == 422

    # PATCH note only -> preserves existing coordinates
    patch_note = client.patch(
        f"/api/v1/checkins/{checkin_id}",
        headers=headers,
        json={"note": "Updated note"},
    )
    assert patch_note.status_code == 200
    assert patch_note.json()["note"] == "Updated note"
    assert patch_note.json()["latitude"] == -33.8688
    assert patch_note.json()["longitude"] == 151.2093

    # PATCH partial coords rejected with 422
    for bad_patch in (
        {"latitude": 13.75},
        {"longitude": 100.50},
        {"latitude": None},
        {"longitude": None},
        {"latitude": 13.75, "longitude": None},
        {"latitude": None, "longitude": 100.50},
        {"latitude": 91.0, "longitude": 100.50},
    ):
        res = client.patch(f"/api/v1/checkins/{checkin_id}", headers=headers, json=bad_patch)
        assert res.status_code == 422, f"Expected 422 for PATCH {bad_patch}: {res.text}"

    # PATCH both coordinates updates them
    patch_both = client.patch(
        f"/api/v1/checkins/{checkin_id}",
        headers=headers,
        json={"latitude": 13.7307, "longitude": 100.5418},
    )
    assert patch_both.status_code == 200
    assert patch_both.json()["latitude"] == 13.7307
    assert patch_both.json()["longitude"] == 100.5418

    # PATCH both to None clears coordinates
    patch_clear = client.patch(
        f"/api/v1/checkins/{checkin_id}",
        headers=headers,
        json={"latitude": None, "longitude": None},
    )
    assert patch_clear.status_code == 200
    assert patch_clear.json()["latitude"] is None
    assert patch_clear.json()["longitude"] is None


def test_analytics_map_locations_and_unpinned_aggregation(client: TestClient) -> None:
    auth_a = register_user(client, email="map_a@example.com")
    headers_a = auth_headers(auth_a["access_token"])

    auth_b = register_user(client, email="map_b@example.com")
    headers_b = auth_headers(auth_b["access_token"])

    # Fetch auto-created primary membership and create a second membership for User A
    mem_res = client.get("/api/v1/memberships", headers=headers_a)
    assert mem_res.status_code == 200
    primary_id = mem_res.json()[0]["id"]

    second_mem = client.post(
        "/api/v1/memberships",
        headers=headers_a,
        json={
            "name": "Virgin Active",
            "total_cost": 24000,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": 200,
            "locations": ["Virgin Active EmQuartier"],
            "is_active": True,
        },
    )
    assert second_mem.status_code == 201
    virgin_id = second_mem.json()["id"]

    # 1. Historical check-ins at "Virgin Active EmQuartier" BEFORE pinning (different cases, tied categories)
    for payload in (
        {
            "checkin_date": "2026-07-01",
            "venue_type": "gym",
            "membership_id": virgin_id,
            "category": "class",
            "location_name": "Virgin Active EmQuartier",
        },
        {
            "checkin_date": "2026-07-03",
            "venue_type": "gym",
            "membership_id": primary_id,
            "category": "weight_training",
            "location_name": "virgin active emquartier",
        },
        {
            "checkin_date": "2026-07-05",
            "venue_type": "non_gym",
            "category": "class",
            "location_name": "Virgin Active EmQuartier",
        },
        {
            "checkin_date": "2026-07-06",
            "venue_type": "gym",
            "membership_id": virgin_id,
            "category": "weight_training",
            "location_name": "Virgin Active EmQuartier",
        },
    ):
        r = client.post("/api/v1/checkins", headers=headers_a, json=payload)
        assert r.status_code == 201, r.text

    # 2. Unpinned outdoor location (case variations)
    for payload in (
        {
            "checkin_date": "2026-07-02",
            "venue_type": "non_gym",
            "category": "running",
            "location_name": "Lumphini Park",
        },
        {
            "checkin_date": "2026-07-07",
            "venue_type": "non_gym",
            "category": "running",
            "location_name": "lumphini park",
        },
    ):
        assert client.post("/api/v1/checkins", headers=headers_a, json=payload).status_code == 201

    # 3. Direct GPS check-ins with no location_name (rounded to 4 decimal places)
    for payload in (
        {
            "checkin_date": "2026-07-04",
            "venue_type": "non_gym",
            "category": "outdoor_sport",
            "latitude": 13.75631,
            "longitude": 100.50182,
        },
        {
            "checkin_date": "2026-07-08",
            "venue_type": "non_gym",
            "category": "outdoor_sport",
            "latitude": 13.75634,
            "longitude": 100.50181,
        },
    ):
        assert client.post("/api/v1/checkins", headers=headers_a, json=payload).status_code == 201

    # 4. Direct GPS check-in WITH location_name
    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers_a,
            json={
                "checkin_date": "2026-07-09",
                "venue_type": "non_gym",
                "category": "running",
                "location_name": "Benjakitti Park",
                "latitude": 13.7294,
                "longitude": 100.5586,
            },
        ).status_code
        == 201
    )

    # 5. Check-in with neither location_name nor coords (ignored by map/unpinned)
    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers_a,
            json={
                "checkin_date": "2026-07-10",
                "venue_type": "non_gym",
                "category": "cardio",
            },
        ).status_code
        == 201
    )

    # 6. User B adds a pin & check-in to verify strict user isolation
    assert (
        client.put(
            "/api/v1/membership",
            headers=headers_b,
            json=_membership_payload(
                location_pins=[
                    {"name": "Bob Secret Gym", "latitude": 14.0, "longitude": 101.0}
                ]
            ),
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers_b,
            json={
                "checkin_date": "2026-07-05",
                "venue_type": "gym",
                "category": "weight_training",
                "location_name": "Bob Unpinned Spot",
            },
        ).status_code
        == 201
    )

    # Before pinning Virgin Active: it should appear in unpinned_locations
    before_summary = client.get(
        "/api/v1/analytics/summary?as_of_date=2026-07-10", headers=headers_a
    ).json()

    unpinned_before = before_summary["unpinned_locations"]
    assert [u["name"] for u in unpinned_before] == ["Virgin Active EmQuartier", "Lumphini Park"]
    assert unpinned_before[0] == {
        "name": "Virgin Active EmQuartier",
        "total_visits": 4,
        "gym_visits": 3,
        "non_gym_visits": 1,
        "last_visit_date": "2026-07-06",
    }
    assert unpinned_before[1] == {
        "name": "Lumphini Park",
        "total_visits": 2,
        "gym_visits": 0,
        "non_gym_visits": 2,
        "last_visit_date": "2026-07-07",
    }

    map_before = before_summary["map_locations"]
    assert [m["key"] for m in map_before] == [
        "gps:13.7563,100.5018",
        "loc:benjakitti park",
    ]
    assert map_before[0]["name"] == "ตำแหน่ง GPS"
    assert map_before[0]["total_visits"] == 2
    assert map_before[0]["top_category"] == "outdoor_sport"
    assert map_before[0]["last_visit_date"] == "2026-07-08"

    # Now pin "Virgin Active EmQuartier" and "Zero Visit Studio" (0 visits)
    pin_res = client.put(
        "/api/v1/membership",
        headers=headers_a,
        json=_membership_payload(
            location_pins=[
                {
                    "name": "Virgin Active EmQuartier",
                    "latitude": 13.7312,
                    "longitude": 100.5698,
                    "address": "EmQuartier, Sukhumvit",
                },
                {
                    "name": "Zero Visit Studio",
                    "latitude": 13.7450,
                    "longitude": 100.5340,
                    "address": "Siam Paragon",
                },
            ]
        ),
    )
    assert pin_res.status_code == 200

    after_summary = client.get(
        "/api/v1/analytics/summary?as_of_date=2026-07-10", headers=headers_a
    ).json()

    # Virgin Active moved out of unpinned_locations into map_locations!
    assert [u["name"] for u in after_summary["unpinned_locations"]] == ["Lumphini Park"]

    map_after = after_summary["map_locations"]
    assert [m["name"] for m in map_after] == [
        "Virgin Active EmQuartier",
        "ตำแหน่ง GPS",
        "Benjakitti Park",
        "Zero Visit Studio",
    ]

    # Verify historical check-in aggregation + category tie-break (weight_training vs class both=2 -> weight_training wins by ALL_CATEGORIES order)
    virgin_map = map_after[0]
    assert virgin_map["key"] == "loc:virgin active emquartier"
    assert virgin_map["latitude"] == 13.7312
    assert virgin_map["longitude"] == 100.5698
    assert virgin_map["address"] == "EmQuartier, Sukhumvit"
    assert virgin_map["total_visits"] == 4
    assert virgin_map["gym_visits"] == 3
    assert virgin_map["non_gym_visits"] == 1
    assert virgin_map["categories"] == {"weight_training": 2, "class": 2}
    assert virgin_map["top_category"] == "weight_training"
    assert set(virgin_map["membership_ids"]) == {primary_id, virgin_id}
    assert len(virgin_map["membership_names"]) == 2
    assert "Virgin Active" in virgin_map["membership_names"]
    assert virgin_map["last_visit_date"] == "2026-07-06"

    # Verify 0-visit pin still appears cleanly
    zero_pin = map_after[3]
    assert zero_pin == {
        "key": "loc:zero visit studio",
        "name": "Zero Visit Studio",
        "latitude": 13.745,
        "longitude": 100.534,
        "address": "Siam Paragon",
        "total_visits": 0,
        "gym_visits": 0,
        "non_gym_visits": 0,
        "top_category": None,
        "categories": {},
        "membership_ids": [],
        "membership_names": [],
        "last_visit_date": None,
    }

    # Verify strict isolation (none of Bob's pins/locations leaked)
    all_names_a = {m["name"] for m in map_after} | {
        u["name"] for u in after_summary["unpinned_locations"]
    }
    assert "Bob Secret Gym" not in all_names_a
    assert "Bob Unpinned Spot" not in all_names_a


def test_export_json_csv_coordinates_and_csp_headers(client: TestClient) -> None:
    auth = register_user(client, email="mapexport@example.com")
    headers = auth_headers(auth["access_token"])

    assert (
        client.put(
            "/api/v1/membership",
            headers=headers,
            json=_membership_payload(
                location_pins=[
                    {
                        "name": "Jetts Asoke",
                        "latitude": 13.7376,
                        "longitude": 100.5603,
                        "address": "Asoke Tower",
                    }
                ]
            ),
        ).status_code
        == 200
    )

    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers,
            json={
                "checkin_date": "2026-08-01",
                "venue_type": "gym",
                "category": "weight_training",
                "location_name": "Jetts Asoke",
                "latitude": -13.7376,
                "longitude": 100.5603,
            },
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/v1/checkins",
            headers=headers,
            json={
                "checkin_date": "2026-08-02",
                "venue_type": "non_gym",
                "category": "running",
                "location_name": "Park Without Coords",
            },
        ).status_code
        == 201
    )

    # JSON export includes top-level location_pins, membership.location_pins, and checkin coords
    json_res = client.get("/api/v1/export/json", headers=headers)
    assert json_res.status_code == 200
    backup = json_res.json()
    assert backup["location_pins"] == [
        {
            "name": "Jetts Asoke",
            "latitude": 13.7376,
            "longitude": 100.5603,
            "address": "Asoke Tower",
        }
    ]
    assert backup["membership"]["location_pins"] == backup["location_pins"]
    assert len(backup["checkins"]) == 2
    assert backup["checkins"][0]["latitude"] is None
    assert backup["checkins"][0]["longitude"] is None
    assert backup["checkins"][1]["latitude"] == -13.7376
    assert backup["checkins"][1]["longitude"] == 100.5603

    # CSV export includes latitude and longitude columns cleanly
    csv_res = client.get("/api/v1/export/csv", headers=headers)
    assert csv_res.status_code == 200
    reader = csv.DictReader(io.StringIO(csv_res.content.decode("utf-8-sig")))
    assert reader.fieldnames is not None
    assert "latitude" in reader.fieldnames
    assert "longitude" in reader.fieldnames
    rows = list(reader)
    assert len(rows) == 2
    assert rows[0]["checkin_date"] == "2026-08-02"
    assert rows[0]["latitude"] == ""
    assert rows[0]["longitude"] == ""
    assert rows[1]["checkin_date"] == "2026-08-01"
    assert rows[1]["latitude"] == "-13.7376"
    assert rows[1]["longitude"] == "100.5603"

    # CSP header & FastAPI version verification
    health_res = client.get("/api/v1/health")
    assert health_res.status_code == 200
    csp = health_res.headers["content-security-policy"]
    assert csp == CONTENT_SECURITY_POLICY
    assert "script-src 'self';" in csp
    assert (
        "img-src 'self' data: blob: https://*.basemaps.cartocdn.com "
        "https://tile.openstreetmap.org https://*.tile.openstreetmap.org;" in csp
    )
    assert "connect-src 'self' https://nominatim.openstreetmap.org;" in csp

    openapi_res = client.get("/openapi.json")
    assert openapi_res.status_code == 200
    assert openapi_res.json()["info"]["version"] == "2.2.0"


def test_safe_startup_migration_on_pre_v22_database(tmp_path: Path) -> None:
    """Existing v2.1 SQLite DB without location_pins / lat / lng migrates idempotently."""
    db_file = tmp_path / "legacy_v21.db"
    db_url = f"sqlite:///{db_file}"
    legacy_engine = create_db_engine(db_url)

    try:
        # 1. Create a pre-v2.2 schema (exact v2.1 columns without location_pins, latitude, longitude)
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
                        reminder_night_before_time VARCHAR(5) NOT NULL DEFAULT '20:00',
                        reminder_same_day_lead_minutes INTEGER NOT NULL DEFAULT 60,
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
                    VALUES ('u-v21', 'v21@example.com', 'hash', 'Legacy V21', 'Asia/Bangkok', :now, :now)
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
                        saved_locations, favorites, reminder_night_before_time,
                        reminder_same_day_lead_minutes, created_at, updated_at
                    ) VALUES (
                        'mp-v21', 'u-v21', 1, 'Old Gym V21', 15000.0, 'THB',
                        '2026-01-01', '2026-12-31', 150.0, 3,
                        '[]', 4, NULL, '["Silom"]', '[]', '20:00', 60, :now, :now
                    )
                    """
                ),
                {"now": now_iso},
            )
            conn.execute(
                text(
                    """
                    INSERT INTO checkins (
                        id, user_id, membership_id, client_uuid, checkin_date,
                        venue_type, category, location_name, workout_tags,
                        duration_minutes, note, created_at, updated_at
                    ) VALUES (
                        'ci-v21', 'u-v21', NULL, 'legacy-uuid-1', '2026-06-15',
                        'gym', 'weight_training', 'Silom', '[]', 45, 'Old log', :now, :now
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
        plan_cols = {col["name"] for col in inspector.get_columns("membership_plans")}
        assert "location_pins" in plan_cols

        checkin_cols = {col["name"] for col in inspector.get_columns("checkins")}
        assert "latitude" in checkin_cols
        assert "longitude" in checkin_cols

        with legacy_engine.connect() as conn:
            plan_row = conn.execute(
                text("SELECT gym_name, location_pins FROM membership_plans WHERE id = 'mp-v21'")
            ).one()
            assert plan_row[0] == "Old Gym V21"
            assert plan_row[1] == "[]"

            ci_row = conn.execute(
                text("SELECT location_name, latitude, longitude FROM checkins WHERE id = 'ci-v21'")
            ).one()
            assert ci_row[0] == "Silom"
            assert ci_row[1] is None
            assert ci_row[2] is None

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
                auth = register_user(tc, email="new_v22@example.com")
                headers = auth_headers(auth["access_token"])
                put_res = tc.put(
                    "/api/v1/membership",
                    headers=headers,
                    json=_membership_payload(
                        location_pins=[
                            {"name": "Silom Gym", "latitude": 13.729, "longitude": 100.535}
                        ]
                    ),
                )
                assert put_res.status_code == 200
                ci_res = tc.post(
                    "/api/v1/checkins",
                    headers=headers,
                    json={
                        "checkin_date": "2026-08-10",
                        "venue_type": "gym",
                        "category": "weight_training",
                        "location_name": "Silom Gym",
                        "latitude": 13.729,
                        "longitude": 100.535,
                    },
                )
                assert ci_res.status_code == 201
                analytics = tc.get("/api/v1/analytics/summary", headers=headers).json()
                assert len(analytics["map_locations"]) == 1
                assert analytics["map_locations"][0]["total_visits"] == 1
        finally:
            session.close()
    finally:
        legacy_engine.dispose()
