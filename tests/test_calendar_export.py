"""Tests for RFC 5545 .ics calendar, Google Calendar links, and JSON/CSV exports."""

from __future__ import annotations

import csv
import io
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from app.services.calendar_export import _sanitize_csv_cell
from tests.conftest import auth_headers, register_user


def test_calendar_ics_and_google_links(client: TestClient) -> None:
    auth = register_user(client, email="planner@example.com", timezone="Asia/Bangkok")
    headers = auth_headers(auth["access_token"])

    plan_res = client.put(
        "/api/v1/membership",
        headers=headers,
        json={
            "is_gym_member": True,
            "gym_name": "Fitness First, Silom; Tower",
            "total_cost": 18000,
            "currency": "THB",
            "start_date": "2026-01-01",
            "end_date": "2026-12-31",
            "target_cost_per_visit": 150,
            "weekly_goal_days": 3,
            "planned_sessions": [
                {
                    "id": "s1",
                    "weekday": 0,  # Monday
                    "venue_type": "gym",
                    "category": "weight_training",
                    "time": "18:30",
                    "location": "Fitness First, Silom; 3F",
                    "note": "Upper body\nBench + Rows",
                },
                {
                    "id": "s2",
                    "weekday": 5,  # Saturday
                    "venue_type": "non_gym",
                    "category": "running",
                    "time": "07:00",
                    "location": "Lumphini Park",
                    "note": "Long run",
                },
            ],
            "inactivity_alert_days": 4,
            "rest_mode_until": None,
        },
    )
    assert plan_res.status_code == 200

    # 1. Verify .ics download
    ics_res = client.get("/api/v1/calendar/plan.ics", headers=headers)
    assert ics_res.status_code == 200
    assert "text/calendar" in ics_res.headers["content-type"]
    assert 'filename="mygym-diary-plan.ics"' in ics_res.headers["content-disposition"]

    ics_text = ics_res.text
    assert ics_text.startswith("BEGIN:VCALENDAR\r\n")
    assert ics_text.endswith("END:VCALENDAR\r\n")
    assert ics_text.count("BEGIN:VEVENT") == 2
    assert ics_text.count("BEGIN:VALARM") == 2
    assert "TRIGGER:-PT30M" in ics_text
    assert "RRULE:FREQ=WEEKLY;BYDAY=MO" in ics_text
    assert "RRULE:FREQ=WEEKLY;BYDAY=SA" in ics_text
    # RFC 5545 escaping verified (unfolding continuation lines first)
    unfolded = ics_text.replace("\r\n ", "")
    assert r"LOCATION:Fitness First\, Silom\; 3F" in unfolded
    assert r"Upper body\nBench + Rows" in unfolded

    # 2. Verify Google Calendar links
    links_res = client.get("/api/v1/calendar/google-links", headers=headers)
    assert links_res.status_code == 200
    links = links_res.json()
    assert len(links) == 2

    first = links[0]
    assert first["session_id"] == "s1"
    assert first["weekday"] == 0
    assert first["venue_type"] == "gym"
    assert first["category"] == "weight_training"
    assert first["time"] == "18:30"

    parsed = urlparse(first["google_calendar_url"])
    assert parsed.scheme == "https"
    assert parsed.netloc == "calendar.google.com"
    assert parsed.path == "/calendar/render"
    qs = parse_qs(parsed.query)
    assert qs["action"] == ["TEMPLATE"]
    assert qs["ctz"] == ["Asia/Bangkok"]
    assert qs["recur"] == ["RRULE:FREQ=WEEKLY;BYDAY=MO"]
    assert qs["location"] == ["Fitness First, Silom; 3F"]


def test_export_json_and_thai_bom_csv(client: TestClient) -> None:
    auth = register_user(
        client,
        email="export@example.com",
        display_name="คุณภู",
        timezone="Asia/Bangkok",
    )
    headers = auth_headers(auth["access_token"])

    client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-06-10",
            "venue_type": "non_gym",
            "category": "running",
            "location_name": "สวนลุมพินี",
            "workout_tags": ["วิ่งเช้า", "5K"],
            "duration_minutes": 35,
            "note": "วิ่งสวนลุม 5 กม. อากาศดีมาก",
        },
    )
    client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "checkin_date": "2026-06-11",
            "venue_type": "gym",
            "category": "weight_training",
            "location_name": "=HYPERLINK(\"http://evil\")",
            "duration_minutes": 60,
            "note": "เล่นอกและหลัง",
        },
    )

    # JSON backup
    json_res = client.get("/api/v1/export/json", headers=headers)
    assert json_res.status_code == 200
    assert 'filename="mygym-diary-backup.json"' in json_res.headers["content-disposition"]
    backup = json_res.json()
    assert backup["user"]["display_name"] == "คุณภู"
    assert backup["membership"]["currency"] == "THB"
    assert len(backup["checkins"]) == 2

    # CSV export with UTF-8 BOM
    csv_res = client.get("/api/v1/export/csv", headers=headers)
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers["content-type"]
    assert 'filename="mygym-diary-checkins.csv"' in csv_res.headers["content-disposition"]

    raw_bytes = csv_res.content
    assert raw_bytes.startswith(b"\xef\xbb\xbf")  # UTF-8 BOM for Excel

    decoded = raw_bytes.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(decoded)))
    assert len(rows) == 2
    # Ordered DESC by checkin_date
    assert rows[0]["checkin_date"] == "2026-06-11"
    assert rows[0]["note"] == "เล่นอกและหลัง"
    # Formula injection neutralized with leading apostrophe
    assert rows[0]["location_name"].startswith("'")

    assert rows[1]["checkin_date"] == "2026-06-10"
    assert rows[1]["location_name"] == "สวนลุมพินี"
    assert rows[1]["workout_tags"] == "วิ่งเช้า, 5K"
    assert rows[1]["note"] == "วิ่งสวนลุม 5 กม. อากาศดีมาก"


def test_csv_formula_injection_hardening_and_client_uuid_validation(client: TestClient) -> None:
    # Direct unit tests for _sanitize_csv_cell covering all dangerous prefixes and whitespace bypasses
    assert _sanitize_csv_cell(None) == ""
    assert _sanitize_csv_cell("") == ""
    assert _sanitize_csv_cell("Normal Gym") == "Normal Gym"
    assert _sanitize_csv_cell("=1+1") == "'=1+1"
    assert _sanitize_csv_cell("+SUM(A1:A2)") == "'+SUM(A1:A2)"
    assert _sanitize_csv_cell("-2+3") == "'-2+3"
    assert _sanitize_csv_cell("@SUM(1,2)") == "'@SUM(1,2)"
    assert _sanitize_csv_cell("\t=CMD()") == "'\t=CMD()"
    assert _sanitize_csv_cell("\r=CMD()") == "'\r=CMD()"
    assert _sanitize_csv_cell("\n=CMD()") == "'\n=CMD()"
    assert _sanitize_csv_cell("   =SUM(A1:A2)") == "'   =SUM(A1:A2)"
    assert _sanitize_csv_cell("  \t+100") == "'  \t+100"
    assert _sanitize_csv_cell(" \r\n-50") == "' \r\n-50"
    assert _sanitize_csv_cell("  @HYPERLINK()") == "'  @HYPERLINK()"

    auth = register_user(client, email="csvsec@example.com")
    headers = auth_headers(auth["access_token"])

    # Invalid client_uuid characters rejected with 422
    for bad_uuid in ["=1+1", "+cmd", "@evil", "bad uuid", "abc/def", "   =1+1"]:
        bad_res = client.post(
            "/api/v1/checkins",
            headers=headers,
            json={
                "client_uuid": bad_uuid,
                "checkin_date": "2026-06-12",
                "venue_type": "gym",
                "category": "weight_training",
            },
        )
        assert bad_res.status_code == 422, f"Expected 422 for client_uuid={bad_uuid!r}"

    # Valid client_uuid starting with '-' and leading '-' location/note are neutralized in CSV
    ok_res = client.post(
        "/api/v1/checkins",
        headers=headers,
        json={
            "client_uuid": "-sync-uuid-01",
            "checkin_date": "2026-06-12",
            "venue_type": "gym",
            "category": "weight_training",
            "location_name": "-2+3",
            "note": "-100*2",
        },
    )
    assert ok_res.status_code == 201

    csv_res = client.get("/api/v1/export/csv", headers=headers)
    assert csv_res.status_code == 200
    rows = list(csv.DictReader(io.StringIO(csv_res.content.decode("utf-8-sig"))))
    assert len(rows) == 1
    assert rows[0]["location_name"] == "'-2+3"
    assert rows[0]["note"] == "'-100*2"
    assert rows[0]["client_uuid"] == "'-sync-uuid-01"
