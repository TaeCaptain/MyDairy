"""Tests for check-in CRUD, filtering, idempotency, and dual-venue categories."""

from __future__ import annotations

from datetime import date

from fastapi.testclient import TestClient

from app.schemas import ALL_CATEGORIES
from tests.conftest import auth_headers, register_user


def test_create_all_categories_and_venues(client: TestClient) -> None:
    auth = register_user(client, email="cats@example.com")
    headers = auth_headers(auth["access_token"])

    for idx, cat in enumerate(ALL_CATEGORIES):
        venue = "gym" if idx % 2 == 0 else "non_gym"
        res = client.post(
            "/api/v1/checkins",
            headers=headers,
            json={
                "checkin_date": f"2026-05-{10 + idx:02d}",
                "venue_type": venue,
                "category": cat,
                "location_name": "Fitness First" if venue == "gym" else "Lumphini Park",
                "workout_tags": ["Morning", "morning", " Zone 2 "],
                "duration_minutes": 45 + idx * 5,
                "note": f"Session {cat}",
            },
        )
        assert res.status_code == 201, res.text
        body = res.json()
        assert body["category"] == cat
        assert body["venue_type"] == venue
        assert body["workout_tags"] == ["Morning", "Zone 2"]

    listed = client.get("/api/v1/checkins", headers=headers).json()
    assert len(listed) == 7
    # Ordered by checkin_date DESC
    dates = [item["checkin_date"] for item in listed]
    assert dates == sorted(dates, reverse=True)


def test_idempotent_checkin_via_client_uuid(client: TestClient) -> None:
    auth_a = register_user(client, email="idem-a@example.com")
    auth_b = register_user(client, email="idem-b@example.com")
    headers_a = auth_headers(auth_a["access_token"])
    headers_b = auth_headers(auth_b["access_token"])

    payload = {
        "client_uuid": "offline-sync-uuid-001",
        "checkin_date": "2026-06-01",
        "venue_type": "gym",
        "category": "weight_training",
        "duration_minutes": 60,
        "note": "Push day",
    }

    first = client.post("/api/v1/checkins", headers=headers_a, json=payload)
    assert first.status_code == 201
    first_id = first.json()["id"]

    # Replay with same client_uuid returns existing record idempotently (200)
    replay = client.post("/api/v1/checkins", headers=headers_a, json=payload)
    assert replay.status_code == 200
    assert replay.json()["id"] == first_id

    # Only 1 record exists for user A
    all_a = client.get("/api/v1/checkins", headers=headers_a).json()
    assert len(all_a) == 1

    # Different user can use the same client_uuid independently
    other_user = client.post("/api/v1/checkins", headers=headers_b, json=payload)
    assert other_user.status_code == 201
    assert other_user.json()["id"] != first_id


def test_checkin_filters_patch_and_delete(client: TestClient) -> None:
    auth = register_user(client, email="filter@example.com")
    headers = auth_headers(auth["access_token"])

    samples = [
        {"checkin_date": "2026-03-05", "venue_type": "gym", "category": "weight_training"},
        {"checkin_date": "2026-03-20", "venue_type": "non_gym", "category": "running"},
        {"checkin_date": "2026-04-02", "venue_type": "non_gym", "category": "climbing"},
        {"checkin_date": "2026-04-15", "venue_type": "gym", "category": "swimming"},
    ]
    created_ids = []
    for item in samples:
        res = client.post("/api/v1/checkins", headers=headers, json=item)
        assert res.status_code == 201
        created_ids.append(res.json()["id"])

    # Filter by venue_type
    gym_only = client.get("/api/v1/checkins?venue_type=gym", headers=headers).json()
    assert len(gym_only) == 2
    assert all(x["venue_type"] == "gym" for x in gym_only)

    # Filter by category
    climb_only = client.get("/api/v1/checkins?category=climbing", headers=headers).json()
    assert len(climb_only) == 1
    assert climb_only[0]["checkin_date"] == "2026-04-02"

    # Filter by month
    march = client.get("/api/v1/checkins?month=2026-03", headers=headers).json()
    assert len(march) == 2

    # Filter by date range
    ranged = client.get(
        "/api/v1/checkins?from_date=2026-03-15&to_date=2026-04-05",
        headers=headers,
    ).json()
    assert len(ranged) == 2

    # Reversed date range returns 422
    bad_range = client.get(
        "/api/v1/checkins?from_date=2026-04-15&to_date=2026-03-01",
        headers=headers,
    )
    assert bad_range.status_code == 422

    # PATCH updates fields and can clear nullable fields
    target_id = created_ids[0]
    patch_res = client.patch(
        f"/api/v1/checkins/{target_id}",
        headers=headers,
        json={
            "venue_type": "non_gym",
            "category": "outdoor_sport",
            "location_name": "Benjakitti Park",
            "duration_minutes": 75,
            "note": "Tennis match",
        },
    )
    assert patch_res.status_code == 200
    patched = patch_res.json()
    assert patched["venue_type"] == "non_gym"
    assert patched["category"] == "outdoor_sport"
    assert patched["location_name"] == "Benjakitti Park"
    assert patched["duration_minutes"] == 75

    clear_res = client.patch(
        f"/api/v1/checkins/{target_id}",
        headers=headers,
        json={"note": None, "duration_minutes": None},
    )
    assert clear_res.status_code == 200
    assert clear_res.json()["note"] is None
    assert clear_res.json()["duration_minutes"] is None
    # Unspecified fields remain preserved
    assert clear_res.json()["location_name"] == "Benjakitti Park"

    # DELETE removes record
    del_res = client.delete(f"/api/v1/checkins/{target_id}", headers=headers)
    assert del_res.status_code == 204

    # Deleting again yields 404
    del_again = client.delete(f"/api/v1/checkins/{target_id}", headers=headers)
    assert del_again.status_code == 404


def test_checkin_defaults_to_user_local_today(client: TestClient) -> None:
    auth = register_user(client, email="defaults@example.com", timezone="Asia/Bangkok")
    headers = auth_headers(auth["access_token"])

    res = client.post("/api/v1/checkins", headers=headers, json={})
    assert res.status_code == 201
    body = res.json()
    assert body["venue_type"] == "gym"
    assert body["category"] == "weight_training"
    assert body["client_uuid"]
    assert date.fromisoformat(body["checkin_date"])
