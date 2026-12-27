"""Scheduled future workout plan routes (/api/v1/plans)."""

from __future__ import annotations

import calendar
import uuid
from datetime import date

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.deps import get_current_user
from app.models import CheckIn, GymMembership, ScheduledPlan, User
from app.schemas import (
    CheckInOut,
    PlanStatus,
    ScheduledPlanCheckInOut,
    ScheduledPlanCheckInRequest,
    ScheduledPlanCreate,
    ScheduledPlanOut,
    ScheduledPlanUpdate,
)
from app.services.membership import get_primary_active_membership, get_user_local_today

router = APIRouter(prefix="/api/v1/plans", tags=["plans"])


def _get_owned_membership_or_404(
    db: Session,
    user_id: str,
    membership_id: str,
) -> GymMembership:
    membership = db.scalar(
        select(GymMembership).where(
            GymMembership.id == membership_id,
            GymMembership.user_id == user_id,
        )
    )
    if membership is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Membership not found.",
        )
    return membership


def _get_owned_plan_or_404(
    db: Session,
    user_id: str,
    plan_id: str,
) -> ScheduledPlan:
    plan = db.scalar(
        select(ScheduledPlan)
        .options(joinedload(ScheduledPlan.membership))
        .where(
            ScheduledPlan.id == plan_id,
            ScheduledPlan.user_id == user_id,
        )
    )
    if plan is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Scheduled plan not found.",
        )
    return plan


@router.get("", response_model=list[ScheduledPlanOut])
def list_scheduled_plans(
    plan_status: PlanStatus | None = Query(default=None, alias="status"),
    month: str | None = Query(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ScheduledPlanOut]:
    """List the authenticated user's scheduled workout plans ordered chronologically."""
    if from_date and to_date and to_date < from_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="to_date must be greater than or equal to from_date.",
        )

    stmt = (
        select(ScheduledPlan)
        .options(joinedload(ScheduledPlan.membership))
        .where(ScheduledPlan.user_id == current_user.id)
    )

    if plan_status is not None:
        stmt = stmt.where(ScheduledPlan.status == plan_status)
    if month is not None:
        year_str, month_str = month.split("-")
        year_int, month_int = int(year_str), int(month_str)
        last_day = calendar.monthrange(year_int, month_int)[1]
        stmt = stmt.where(
            ScheduledPlan.plan_date >= date(year_int, month_int, 1),
            ScheduledPlan.plan_date <= date(year_int, month_int, last_day),
        )
    if from_date is not None:
        stmt = stmt.where(ScheduledPlan.plan_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(ScheduledPlan.plan_date <= to_date)

    stmt = stmt.order_by(
        ScheduledPlan.plan_date.asc(),
        ScheduledPlan.plan_time.asc(),
        ScheduledPlan.created_at.asc(),
    )
    records = db.scalars(stmt).all()
    return [ScheduledPlanOut.model_validate(item) for item in records]


@router.post("", response_model=ScheduledPlanOut, status_code=status.HTTP_201_CREATED)
def create_scheduled_plan(
    payload: ScheduledPlanCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ScheduledPlanOut:
    """Create a scheduled future workout plan for the authenticated user."""
    resolved_membership: GymMembership | None = None
    if payload.venue_type == "gym":
        if payload.membership_id is not None:
            resolved_membership = _get_owned_membership_or_404(
                db, current_user.id, payload.membership_id
            )
        else:
            resolved_membership = get_primary_active_membership(db, current_user)

    record = ScheduledPlan(
        user_id=current_user.id,
        plan_date=payload.plan_date,
        plan_time=payload.plan_time,
        venue_type=payload.venue_type,
        membership_id=resolved_membership.id if resolved_membership is not None else None,
        category=payload.category,
        location_name=payload.location_name,
        duration_minutes=payload.duration_minutes,
        workout_tags=payload.workout_tags,
        note=payload.note,
        reminder_mode=payload.reminder_mode,
        status="planned",
        completed_checkin_id=None,
    )
    record.membership = resolved_membership
    db.add(record)
    db.commit()
    db.refresh(record)
    if record.membership_id is not None:
        db.refresh(record, attribute_names=["membership"])
    return ScheduledPlanOut.model_validate(record)


@router.patch("/{plan_id}", response_model=ScheduledPlanOut)
def update_scheduled_plan(
    plan_id: str,
    payload: ScheduledPlanUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ScheduledPlanOut:
    """Update or reschedule an owned workout plan (cannot directly set status='completed')."""
    record = _get_owned_plan_or_404(db, current_user.id, plan_id)

    non_nullable_fields = {
        "plan_date",
        "plan_time",
        "venue_type",
        "category",
        "workout_tags",
        "reminder_mode",
        "status",
    }
    for field_name in payload.model_fields_set:
        if field_name == "membership_id":
            continue
        value = getattr(payload, field_name)
        if field_name in non_nullable_fields and value is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{field_name} cannot be null.",
            )
        setattr(record, field_name, value)

    if "status" in payload.model_fields_set and record.status in {"planned", "skipped"}:
        record.completed_checkin_id = None

    # Enforce venue_type <-> membership_id invariants and strict ownership
    if record.venue_type == "non_gym":
        record.membership_id = None
        record.membership = None
    else:
        if "membership_id" in payload.model_fields_set:
            if payload.membership_id is not None:
                owned = _get_owned_membership_or_404(db, current_user.id, payload.membership_id)
                record.membership_id = owned.id
                record.membership = owned
            else:
                record.membership_id = None
                record.membership = None
        elif record.membership_id is None and "venue_type" in payload.model_fields_set:
            primary = get_primary_active_membership(db, current_user)
            record.membership_id = primary.id if primary is not None else None
            record.membership = primary

    db.add(record)
    db.commit()
    db.refresh(record)
    db.refresh(record, attribute_names=["membership"])
    return ScheduledPlanOut.model_validate(record)


@router.post(
    "/{plan_id}/checkin",
    response_model=ScheduledPlanCheckInOut,
    status_code=status.HTTP_201_CREATED,
)
def checkin_scheduled_plan(
    plan_id: str,
    payload: ScheduledPlanCheckInRequest | None = Body(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ScheduledPlanCheckInOut:
    """Convert an owned scheduled workout plan into a real CheckIn atomically."""
    plan = _get_owned_plan_or_404(db, current_user.id, plan_id)
    if plan.status == "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="แผนนี้ถูกเช็คอินไปแล้ว",
        )

    fields_set = payload.model_fields_set if payload is not None else set()
    local_today = get_user_local_today(current_user)

    default_checkin_date = plan.plan_date if plan.plan_date <= local_today else local_today
    checkin_date = (
        payload.checkin_date
        if payload is not None and "checkin_date" in fields_set and payload.checkin_date is not None
        else default_checkin_date
    )
    venue_type = (
        payload.venue_type
        if payload is not None and "venue_type" in fields_set and payload.venue_type is not None
        else plan.venue_type
    )
    category = (
        payload.category
        if payload is not None and "category" in fields_set and payload.category is not None
        else plan.category
    )
    location_name = (
        payload.location_name
        if payload is not None and "location_name" in fields_set
        else plan.location_name
    )
    duration_minutes = (
        payload.duration_minutes
        if payload is not None and "duration_minutes" in fields_set
        else plan.duration_minutes
    )
    workout_tags = (
        payload.workout_tags
        if payload is not None and "workout_tags" in fields_set and payload.workout_tags is not None
        else list(plan.workout_tags or [])
    )
    note = (
        payload.note
        if payload is not None and "note" in fields_set
        else plan.note
    )
    client_uuid = (
        payload.client_uuid
        if payload is not None and payload.client_uuid
        else str(uuid.uuid4())
    )

    resolved_membership: GymMembership | None = None
    if venue_type == "gym":
        if payload is not None and "membership_id" in fields_set:
            if payload.membership_id is not None:
                resolved_membership = _get_owned_membership_or_404(
                    db, current_user.id, payload.membership_id
                )
        elif plan.membership_id is not None:
            resolved_membership = _get_owned_membership_or_404(
                db, current_user.id, plan.membership_id
            )
        else:
            resolved_membership = get_primary_active_membership(db, current_user)

    checkin = CheckIn(
        user_id=current_user.id,
        membership_id=resolved_membership.id if resolved_membership is not None else None,
        client_uuid=client_uuid,
        checkin_date=checkin_date,
        venue_type=venue_type,
        category=category,
        location_name=location_name,
        workout_tags=workout_tags,
        duration_minutes=duration_minutes,
        note=note,
    )
    checkin.membership = resolved_membership
    db.add(checkin)
    try:
        db.flush()
        plan.status = "completed"
        plan.completed_checkin_id = checkin.id
        db.add(plan)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Check-in client_uuid already exists.",
        ) from exc

    db.refresh(checkin)
    db.refresh(plan)
    if checkin.membership_id is not None:
        db.refresh(checkin, attribute_names=["membership"])
    if plan.membership_id is not None:
        db.refresh(plan, attribute_names=["membership"])

    return ScheduledPlanCheckInOut(
        plan=ScheduledPlanOut.model_validate(plan),
        checkin=CheckInOut.model_validate(checkin),
    )


@router.delete("/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_scheduled_plan(
    plan_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Delete an ownership-verified scheduled workout plan."""
    record = _get_owned_plan_or_404(db, current_user.id, plan_id)
    db.delete(record)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
