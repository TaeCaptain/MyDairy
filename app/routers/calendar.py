"""Calendar sync routes (/api/v1/calendar)."""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.deps import get_current_user
from app.models import ScheduledPlan, User
from app.schemas import GoogleCalendarLinkItem
from app.services.calendar_export import (
    build_google_calendar_links,
    build_ics_calendar,
    build_scheduled_plan_ics,
)
from app.services.membership import get_or_create_membership, get_user_local_today

router = APIRouter(prefix="/api/v1/calendar", tags=["calendar"])


@router.get("/plan.ics")
def download_plan_ics(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Export recurring sessions and upcoming scheduled workout plans as an RFC 5545 .ics file."""
    plan = get_or_create_membership(db, current_user)
    local_today = get_user_local_today(current_user)
    cutoff_date = local_today - timedelta(days=2)

    upcoming_plans = list(
        db.scalars(
            select(ScheduledPlan)
            .options(joinedload(ScheduledPlan.membership))
            .where(
                ScheduledPlan.user_id == current_user.id,
                ScheduledPlan.status == "planned",
                ScheduledPlan.plan_date >= cutoff_date,
            )
            .order_by(
                ScheduledPlan.plan_date.asc(),
                ScheduledPlan.plan_time.asc(),
                ScheduledPlan.created_at.asc(),
            )
        ).all()
    )

    ics_content = build_ics_calendar(
        user=current_user,
        plan=plan,
        as_of_date=local_today,
        scheduled_plans=upcoming_plans,
    )
    return Response(
        content=ics_content.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="mygym-diary-plan.ics"',
        },
    )


@router.get("/scheduled/{plan_id}.ics")
def download_scheduled_plan_ics(
    plan_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Export a single ownership-verified ScheduledPlan as an RFC 5545 .ics file."""
    scheduled = db.scalar(
        select(ScheduledPlan)
        .options(joinedload(ScheduledPlan.membership))
        .where(
            ScheduledPlan.id == plan_id,
            ScheduledPlan.user_id == current_user.id,
        )
    )
    if scheduled is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Scheduled plan not found.",
        )

    membership_plan = get_or_create_membership(db, current_user)
    ics_content = build_scheduled_plan_ics(
        user=current_user,
        membership_plan=membership_plan,
        scheduled_plan=scheduled,
    )
    filename = f"mygym-plan-{scheduled.plan_date.isoformat()}.ics"
    return Response(
        content=ics_content.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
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
