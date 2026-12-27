"""Calendar sync routes (/api/v1/calendar)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import User
from app.schemas import GoogleCalendarLinkItem
from app.services.calendar_export import build_google_calendar_links, build_ics_calendar
from app.services.membership import get_or_create_membership

router = APIRouter(prefix="/api/v1/calendar", tags=["calendar"])


@router.get("/plan.ics")
def download_plan_ics(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Export the user's weekly planned workout sessions as an RFC 5545 .ics calendar file."""
    plan = get_or_create_membership(db, current_user)
    ics_content = build_ics_calendar(user=current_user, plan=plan)
    return Response(
        content=ics_content.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="mygym-diary-plan.ics"',
        },
    )


@router.get("/google-links", response_model=list[GoogleCalendarLinkItem])
def get_google_calendar_links(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[GoogleCalendarLinkItem]:
    """Return Google Calendar recurring event template URLs for each planned workout session."""
    plan = get_or_create_membership(db, current_user)
    return build_google_calendar_links(user=current_user, plan=plan)
