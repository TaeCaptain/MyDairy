"""Workout check-in CRUD and idempotent creation routes (/api/v1/checkins)."""

from __future__ import annotations

import calendar
import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import CheckIn, User
from app.schemas import CheckInCreate, CheckInOut, CheckInUpdate, VenueType, WorkoutCategory
from app.services.membership import get_user_local_today

router = APIRouter(prefix="/api/v1/checkins", tags=["checkins"])


@router.get("", response_model=list[CheckInOut])
def list_checkins(
    venue_type: VenueType | None = Query(default=None),
    category: WorkoutCategory | None = Query(default=None),
    month: str | None = Query(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[CheckInOut]:
    """List the authenticated user's check-ins with optional venue, category, and date filters."""
    if from_date and to_date and to_date < from_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="to_date must be greater than or equal to from_date.",
        )

    stmt = select(CheckIn).where(CheckIn.user_id == current_user.id)

    if venue_type is not None:
        stmt = stmt.where(CheckIn.venue_type == venue_type)
    if category is not None:
        stmt = stmt.where(CheckIn.category == category)
    if month is not None:
        year_str, month_str = month.split("-")
        year_int, month_int = int(year_str), int(month_str)
        last_day = calendar.monthrange(year_int, month_int)[1]
        stmt = stmt.where(
            CheckIn.checkin_date >= date(year_int, month_int, 1),
            CheckIn.checkin_date <= date(year_int, month_int, last_day),
        )
    if from_date is not None:
        stmt = stmt.where(CheckIn.checkin_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(CheckIn.checkin_date <= to_date)

    stmt = stmt.order_by(CheckIn.checkin_date.desc(), CheckIn.created_at.desc())
    records = db.scalars(stmt).all()
    return [CheckInOut.model_validate(item) for item in records]


@router.post("", response_model=CheckInOut, status_code=status.HTTP_201_CREATED)
def create_checkin(
    payload: CheckInCreate,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CheckInOut:
    """Create a workout check-in idempotently by (user_id, client_uuid)."""
    client_uuid = payload.client_uuid or str(uuid.uuid4())

    existing = db.scalar(
        select(CheckIn).where(
            CheckIn.user_id == current_user.id,
            CheckIn.client_uuid == client_uuid,
        )
    )
    if existing is not None:
        response.status_code = status.HTTP_200_OK
        return CheckInOut.model_validate(existing)

    checkin_date = payload.checkin_date or get_user_local_today(current_user)
    record = CheckIn(
        user_id=current_user.id,
        client_uuid=client_uuid,
        checkin_date=checkin_date,
        venue_type=payload.venue_type,
        category=payload.category,
        location_name=payload.location_name,
        workout_tags=payload.workout_tags,
        duration_minutes=payload.duration_minutes,
        note=payload.note,
    )
    db.add(record)
    try:
        db.commit()
        db.refresh(record)
        response.status_code = status.HTTP_201_CREATED
        return CheckInOut.model_validate(record)
    except IntegrityError:
        db.rollback()
        existing = db.scalar(
            select(CheckIn).where(
                CheckIn.user_id == current_user.id,
                CheckIn.client_uuid == client_uuid,
            )
        )
        if existing is not None:
            response.status_code = status.HTTP_200_OK
            return CheckInOut.model_validate(existing)
        raise


@router.patch("/{checkin_id}", response_model=CheckInOut)
def update_checkin(
    checkin_id: str,
    payload: CheckInUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CheckInOut:
    """Update an existing check-in owned by the authenticated user."""
    record = db.scalar(
        select(CheckIn).where(
            CheckIn.id == checkin_id,
            CheckIn.user_id == current_user.id,
        )
    )
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Check-in not found.",
        )

    non_nullable_fields = {"checkin_date", "venue_type", "category", "workout_tags"}
    for field_name in payload.model_fields_set:
        value = getattr(payload, field_name)
        if field_name in non_nullable_fields and value is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{field_name} cannot be null.",
            )
        setattr(record, field_name, value)

    db.add(record)
    db.commit()
    db.refresh(record)
    return CheckInOut.model_validate(record)


@router.delete("/{checkin_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_checkin(
    checkin_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Delete an existing check-in owned by the authenticated user."""
    record = db.scalar(
        select(CheckIn).where(
            CheckIn.id == checkin_id,
            CheckIn.user_id == current_user.id,
        )
    )
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Check-in not found.",
        )

    db.delete(record)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
