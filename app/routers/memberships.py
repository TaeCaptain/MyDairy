"""Multi-membership CRUD routes (/api/v1/memberships)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import CheckIn, GymMembership, MembershipPlan, ScheduledPlan, User
from app.schemas import GymMembershipCreate, GymMembershipOut, GymMembershipUpdate
from app.services.membership import (
    ensure_initial_membership,
    get_or_create_membership,
    list_user_memberships,
    sync_plan_from_memberships,
)

router = APIRouter(prefix="/api/v1/memberships", tags=["memberships"])


@router.get("", response_model=list[GymMembershipOut])
def get_memberships(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[GymMembershipOut]:
    """List all gym memberships owned by the current user (active first, then oldest first)."""
    items = list_user_memberships(db, current_user)
    return [GymMembershipOut.model_validate(item) for item in items]


@router.post("", response_model=GymMembershipOut, status_code=status.HTTP_201_CREATED)
def create_membership(
    payload: GymMembershipCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> GymMembershipOut:
    """Create a new gym membership for the current user."""
    plan = db.scalar(select(MembershipPlan).where(MembershipPlan.user_id == current_user.id))
    if plan is None:
        plan = MembershipPlan(
            user_id=current_user.id,
            is_gym_member=payload.is_active,
            gym_name=payload.name,
            total_cost=payload.total_cost,
            currency=payload.currency,
            start_date=payload.start_date,
            end_date=payload.end_date,
            target_cost_per_visit=payload.target_cost_per_visit,
            weekly_goal_days=3,
            planned_sessions=[],
            inactivity_alert_days=4,
            rest_mode_until=None,
            saved_locations=[],
            favorites=[],
            reminder_night_before_time="20:00",
            reminder_same_day_lead_minutes=60,
        )
        db.add(plan)
        db.flush()
    else:
        ensure_initial_membership(db, current_user, plan)

    record = GymMembership(
        user_id=current_user.id,
        name=payload.name,
        total_cost=payload.total_cost,
        currency=payload.currency,
        start_date=payload.start_date,
        end_date=payload.end_date,
        target_cost_per_visit=payload.target_cost_per_visit,
        locations=payload.locations,
        default_category=payload.default_category,
        is_active=payload.is_active,
    )
    db.add(record)
    db.flush()

    sync_plan_from_memberships(db, plan, current_user.id)
    db.commit()
    db.refresh(record)
    return GymMembershipOut.model_validate(record)


@router.patch("/{membership_id}", response_model=GymMembershipOut)
def update_membership_item(
    membership_id: str,
    payload: GymMembershipUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> GymMembershipOut:
    """Update an ownership-verified gym membership."""
    record = db.scalar(
        select(GymMembership).where(
            GymMembership.id == membership_id,
            GymMembership.user_id == current_user.id,
        )
    )
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Membership not found.",
        )

    non_nullable_fields = {
        "name",
        "total_cost",
        "currency",
        "start_date",
        "end_date",
        "locations",
        "is_active",
    }
    for field_name in payload.model_fields_set:
        value = getattr(payload, field_name)
        if field_name in non_nullable_fields and value is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{field_name} cannot be null.",
            )
        setattr(record, field_name, value)

    if record.end_date < record.start_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="end_date must be greater than or equal to start_date.",
        )

    db.add(record)
    db.flush()

    plan = get_or_create_membership(db, current_user, auto_migrate_memberships=False)
    sync_plan_from_memberships(db, plan, current_user.id)
    db.commit()
    db.refresh(record)
    return GymMembershipOut.model_validate(record)


@router.delete("/{membership_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_membership_item(
    membership_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Delete an ownership-verified membership while preserving check-in history."""
    record = db.scalar(
        select(GymMembership).where(
            GymMembership.id == membership_id,
            GymMembership.user_id == current_user.id,
        )
    )
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Membership not found.",
        )

    # Preserve workout history and scheduled plans by nulling membership_id
    db.execute(
        update(CheckIn)
        .where(
            CheckIn.user_id == current_user.id,
            CheckIn.membership_id == membership_id,
        )
        .values(membership_id=None)
    )
    db.execute(
        update(ScheduledPlan)
        .where(
            ScheduledPlan.user_id == current_user.id,
            ScheduledPlan.membership_id == membership_id,
        )
        .values(membership_id=None)
    )

    plan = get_or_create_membership(db, current_user, auto_migrate_memberships=False)
    if plan.favorites:
        cleaned_favorites = []
        changed = False
        for fav in plan.favorites:
            fav_copy = dict(fav)
            if fav_copy.get("membership_id") == membership_id:
                fav_copy["membership_id"] = None
                changed = True
            cleaned_favorites.append(fav_copy)
        if changed:
            plan.favorites = cleaned_favorites
            db.add(plan)

    db.delete(record)
    db.flush()

    sync_plan_from_memberships(db, plan, current_user.id)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
