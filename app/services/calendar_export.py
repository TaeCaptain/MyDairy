"""Calendar (.ics & Google Calendar links) and data export (CSV/JSON) services."""

from __future__ import annotations

import csv
import io
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from urllib.parse import urlencode

from app.models import CheckIn, MembershipPlan, User
from app.schemas import (
    CATEGORY_LABELS,
    VENUE_LABELS,
    GoogleCalendarLinkItem,
    get_user_zoneinfo,
)

RFC5545_BYDAY = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r", "\n")
CSV_FORMULA_TRIGGER_CHARS = ("=", "+", "-", "@")


def escape_ics_text(value: str) -> str:
    """Escape special characters according to RFC 5545 Section 3.3.11."""
    return (
        value.replace("\\", "\\\\")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\n", "\\n")
        .replace(";", "\\;")
        .replace(",", "\\,")
    )


def fold_ics_line(line: str, limit: int = 75) -> str:
    """Fold a single ICS content line so no line exceeds 75 UTF-8 octets."""
    encoded = line.encode("utf-8")
    if len(encoded) <= limit:
        return line

    chunks: list[str] = []
    current = ""
    current_bytes = 0
    max_bytes = limit
    for ch in line:
        ch_bytes = len(ch.encode("utf-8"))
        if current_bytes + ch_bytes > max_bytes:
            chunks.append(current)
            current = " " + ch
            current_bytes = 1 + ch_bytes
            max_bytes = limit
        else:
            current += ch
            current_bytes += ch_bytes
    if current:
        chunks.append(current)
    return "\r\n".join(chunks)


def _next_session_start(
    weekday: int,
    hhmm: str,
    today: date,
) -> tuple[datetime, datetime]:
    hour_str, minute_str = hhmm.split(":")
    session_time = time(int(hour_str), int(minute_str))
    days_ahead = (weekday - today.weekday()) % 7
    target_date = today + timedelta(days=days_ahead)
    start_dt = datetime.combine(target_date, session_time)
    end_dt = start_dt + timedelta(minutes=60)
    return start_dt, end_dt


def _session_title_and_location(
    session: dict[str, Any],
    plan: MembershipPlan,
) -> tuple[str, str | None, str]:
    venue_type = str(session.get("venue_type", "gym"))
    category = str(session.get("category", "weight_training"))
    cat_label = CATEGORY_LABELS.get(category, category)
    venue_label = VENUE_LABELS.get(venue_type, venue_type)

    location = session.get("location")
    if not location and venue_type == "gym" and plan.gym_name:
        location = plan.gym_name

    title = f"MyGym Diary: {cat_label} ({venue_label})"
    note = session.get("note")
    details_parts = [f"Venue: {venue_label}", f"Category: {cat_label}"]
    if note:
        details_parts.append(f"Note: {note}")
    details = "\n".join(details_parts)
    return title, location, details


def build_ics_calendar(user: User, plan: MembershipPlan, as_of_date: date | None = None) -> str:
    """Generate a valid RFC 5545 .ics calendar for the user's weekly planned sessions."""
    tz = get_user_zoneinfo(user.timezone)
    tz_name = str(tz)
    today = as_of_date or datetime.now(tz).date()
    dtstamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")

    lines: list[str] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//MyGym Diary//Workout Planner 1.0//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{escape_ics_text(f'MyGym Diary - {plan.gym_name}')}",
        f"X-WR-TIMEZONE:{escape_ics_text(tz_name)}",
    ]

    for session in plan.planned_sessions or []:
        session_id = str(session.get("id", "session"))
        weekday = int(session.get("weekday", 0))
        hhmm = str(session.get("time", "18:00"))
        byday = RFC5545_BYDAY[weekday % 7]

        start_dt, end_dt = _next_session_start(weekday, hhmm, today)
        title, location, details = _session_title_and_location(session, plan)

        uid = f"{user.id}-{session_id}@mygymdiary.local"
        lines.extend(
            [
                "BEGIN:VEVENT",
                f"UID:{escape_ics_text(uid)}",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART;TZID={escape_ics_text(tz_name)}:{start_dt.strftime('%Y%m%dT%H%M%S')}",
                f"DTEND;TZID={escape_ics_text(tz_name)}:{end_dt.strftime('%Y%m%dT%H%M%S')}",
                f"RRULE:FREQ=WEEKLY;BYDAY={byday}",
                f"SUMMARY:{escape_ics_text(title)}",
                f"DESCRIPTION:{escape_ics_text(details)}",
            ]
        )
        if location:
            lines.append(f"LOCATION:{escape_ics_text(str(location))}")

        lines.extend(
            [
                "BEGIN:VALARM",
                "TRIGGER:-PT30M",
                "ACTION:DISPLAY",
                f"DESCRIPTION:{escape_ics_text(f'Reminder: {title} in 30 minutes')}",
                "END:VALARM",
                "END:VEVENT",
            ]
        )

    lines.append("END:VCALENDAR")
    folded = [fold_ics_line(line) for line in lines]
    return "\r\n".join(folded) + "\r\n"


def build_google_calendar_links(
    user: User,
    plan: MembershipPlan,
    as_of_date: date | None = None,
) -> list[GoogleCalendarLinkItem]:
    """Generate Google Calendar template URLs with weekly recurrence for each planned session."""
    tz = get_user_zoneinfo(user.timezone)
    tz_name = str(tz)
    today = as_of_date or datetime.now(tz).date()

    items: list[GoogleCalendarLinkItem] = []
    for session in plan.planned_sessions or []:
        session_id = str(session.get("id", "session"))
        weekday = int(session.get("weekday", 0))
        hhmm = str(session.get("time", "18:00"))
        venue_type = str(session.get("venue_type", "gym"))
        category = str(session.get("category", "weight_training"))
        byday = RFC5545_BYDAY[weekday % 7]

        start_dt, end_dt = _next_session_start(weekday, hhmm, today)
        title, location, details = _session_title_and_location(session, plan)

        params: dict[str, str] = {
            "action": "TEMPLATE",
            "text": title,
            "dates": f"{start_dt.strftime('%Y%m%dT%H%M%S')}/{end_dt.strftime('%Y%m%dT%H%M%S')}",
            "ctz": tz_name,
            "recur": f"RRULE:FREQ=WEEKLY;BYDAY={byday}",
            "details": details,
        }
        if location:
            params["location"] = str(location)

        url = f"https://calendar.google.com/calendar/render?{urlencode(params)}"
        items.append(
            GoogleCalendarLinkItem(
                session_id=session_id,
                weekday=weekday,
                title=title,
                venue_type=venue_type,  # type: ignore[arg-type]
                category=category,  # type: ignore[arg-type]
                time=hhmm,
                location=location,
                google_calendar_url=url,
            )
        )
    return items


def _sanitize_csv_cell(value: str | None) -> str:
    if not value:
        return ""
    if value.startswith(CSV_FORMULA_PREFIXES) or value.lstrip(" \t\r\n").startswith(
        CSV_FORMULA_TRIGGER_CHARS
    ):
        return "'" + value
    return value


def build_checkins_csv(checkins: list[CheckIn]) -> bytes:
    """Build a UTF-8 with BOM CSV file so Excel opens Thai and Unicode text cleanly."""
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(
        [
            "id",
            "checkin_date",
            "venue_type",
            "category",
            "location_name",
            "workout_tags",
            "duration_minutes",
            "note",
            "client_uuid",
            "created_at",
        ]
    )
    for item in checkins:
        tags_joined = ", ".join(item.workout_tags or [])
        writer.writerow(
            [
                item.id,
                item.checkin_date.isoformat(),
                item.venue_type,
                item.category,
                _sanitize_csv_cell(item.location_name),
                _sanitize_csv_cell(tags_joined),
                item.duration_minutes if item.duration_minutes is not None else "",
                _sanitize_csv_cell(item.note),
                _sanitize_csv_cell(item.client_uuid),
                item.created_at.isoformat() if item.created_at else "",
            ]
        )
    return ("\ufeff" + output.getvalue()).encode("utf-8")
