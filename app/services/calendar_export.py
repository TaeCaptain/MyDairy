"""Calendar (.ics & Google Calendar links) and data export (CSV/JSON) services."""

from __future__ import annotations

import csv
import io
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from urllib.parse import urlencode

from app.models import CheckIn, MembershipPlan, ScheduledPlan, User
from app.schemas import (
    CATEGORY_LABELS,
    THAI_CATEGORY_LABELS,
    THAI_VENUE_LABELS,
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


def build_scheduled_plan_vevent(
    plan: ScheduledPlan,
    timezone: str,
    night_before_time: str = "20:00",
    same_day_lead_minutes: int = 60,
    *,
    dtstamp: str | None = None,
) -> str:
    """Generate a single-date RFC 5545 VEVENT (folded) with exact VALARMs for a ScheduledPlan."""
    tz = get_user_zoneinfo(timezone)
    tz_name = str(tz)
    stamp = dtstamp or datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")

    hour_str, minute_str = (plan.plan_time or "18:00").split(":")
    start_dt = datetime.combine(plan.plan_date, time(int(hour_str), int(minute_str)))
    duration = plan.duration_minutes if plan.duration_minutes is not None else 60
    end_dt = start_dt + timedelta(minutes=duration)

    venue_label = THAI_VENUE_LABELS.get(plan.venue_type, plan.venue_type)
    cat_label = THAI_CATEGORY_LABELS.get(plan.category, plan.category)
    summary = f"[{venue_label}] {cat_label}"
    if plan.location_name:
        summary = f"{summary} - {plan.location_name}"

    location = plan.location_name or (plan.membership_name if plan.venue_type == "gym" else None)

    details_parts = [f"สถานที่: {venue_label}", f"ประเภท: {cat_label}"]
    if plan.membership_name:
        details_parts.append(f"สมาชิก: {plan.membership_name}")
    if plan.workout_tags:
        details_parts.append(f"แท็ก: {', '.join(plan.workout_tags)}")
    if plan.note:
        details_parts.append(f"โน้ต: {plan.note}")
    details = "\n".join(details_parts)

    uid = f"{plan.user_id}-scheduled-{plan.id}@mygymdiary.local"
    lines: list[str] = [
        "BEGIN:VEVENT",
        f"UID:{escape_ics_text(uid)}",
        f"DTSTAMP:{stamp}",
        f"DTSTART;TZID={escape_ics_text(tz_name)}:{start_dt.strftime('%Y%m%dT%H%M%S')}",
        f"DTEND;TZID={escape_ics_text(tz_name)}:{end_dt.strftime('%Y%m%dT%H%M%S')}",
        f"SUMMARY:{escape_ics_text(summary)}",
        f"DESCRIPTION:{escape_ics_text(details)}",
    ]
    if location:
        lines.append(f"LOCATION:{escape_ics_text(str(location))}")

    if plan.reminder_mode in {"same_day", "both"}:
        lead_mins = max(0, int(same_day_lead_minutes))
        alarm_desc = (
            f"เตือนก่อนออกกำลังกาย {lead_mins} นาที: {summary}"
            if lead_mins > 0
            else f"ได้เวลาออกกำลังกายแล้ว: {summary}"
        )
        lines.extend(
            [
                "BEGIN:VALARM",
                f"TRIGGER:-PT{lead_mins}M",
                "ACTION:DISPLAY",
                f"DESCRIPTION:{escape_ics_text(alarm_desc)}",
                "END:VALARM",
            ]
        )

    if plan.reminder_mode in {"night_before", "both"}:
        nb_hour_str, nb_minute_str = (night_before_time or "20:00").split(":")
        night_before_dt = datetime.combine(
            plan.plan_date - timedelta(days=1),
            time(int(nb_hour_str), int(nb_minute_str)),
        )
        diff_minutes = max(0, int((start_dt - night_before_dt).total_seconds() // 60))
        nb_desc = f"เตือนล่วงหน้า (พรุ่งนี้ {plan.plan_time} น.): {summary}"
        lines.extend(
            [
                "BEGIN:VALARM",
                f"TRIGGER:-PT{diff_minutes}M",
                "ACTION:DISPLAY",
                f"DESCRIPTION:{escape_ics_text(nb_desc)}",
                "END:VALARM",
            ]
        )

    lines.append("END:VEVENT")
    return "\r\n".join(fold_ics_line(line) for line in lines)


def build_scheduled_plan_ics(
    user: User,
    membership_plan: MembershipPlan,
    scheduled_plan: ScheduledPlan,
) -> str:
    """Generate a single-event RFC 5545 .ics calendar for a ScheduledPlan."""
    tz = get_user_zoneinfo(user.timezone)
    tz_name = str(tz)
    dtstamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")

    header_lines: list[str] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//MyGym Diary//Workout Planner 2.1//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{escape_ics_text(f'MyGym Diary - {membership_plan.gym_name}')}",
        f"X-WR-TIMEZONE:{escape_ics_text(tz_name)}",
    ]
    blocks = [fold_ics_line(line) for line in header_lines]
    blocks.append(
        build_scheduled_plan_vevent(
            plan=scheduled_plan,
            timezone=tz_name,
            night_before_time=membership_plan.reminder_night_before_time or "20:00",
            same_day_lead_minutes=(
                membership_plan.reminder_same_day_lead_minutes
                if membership_plan.reminder_same_day_lead_minutes is not None
                else 60
            ),
            dtstamp=dtstamp,
        )
    )
    blocks.append("END:VCALENDAR")
    return "\r\n".join(blocks) + "\r\n"


def build_ics_calendar(
    user: User,
    plan: MembershipPlan,
    as_of_date: date | None = None,
    scheduled_plans: list[ScheduledPlan] | None = None,
) -> str:
    """Generate a valid RFC 5545 .ics calendar for recurring sessions and scheduled plans."""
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

    blocks = [fold_ics_line(line) for line in lines]

    night_before_time = plan.reminder_night_before_time or "20:00"
    same_day_lead_minutes = (
        plan.reminder_same_day_lead_minutes
        if plan.reminder_same_day_lead_minutes is not None
        else 60
    )
    for scheduled in scheduled_plans or []:
        blocks.append(
            build_scheduled_plan_vevent(
                plan=scheduled,
                timezone=tz_name,
                night_before_time=night_before_time,
                same_day_lead_minutes=same_day_lead_minutes,
                dtstamp=dtstamp,
            )
        )

    blocks.append("END:VCALENDAR")
    return "\r\n".join(blocks) + "\r\n"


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
            "membership_name",
            "category",
            "location_name",
            "latitude",
            "longitude",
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
                _sanitize_csv_cell(item.membership_name),
                item.category,
                _sanitize_csv_cell(item.location_name),
                item.latitude if item.latitude is not None else "",
                item.longitude if item.longitude is not None else "",
                _sanitize_csv_cell(tags_joined),
                item.duration_minutes if item.duration_minutes is not None else "",
                _sanitize_csv_cell(item.note),
                _sanitize_csv_cell(item.client_uuid),
                item.created_at.isoformat() if item.created_at else "",
            ]
        )
    return ("\ufeff" + output.getvalue()).encode("utf-8")
