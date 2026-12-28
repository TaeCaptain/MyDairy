"""Membership & workout planner configuration routes (/api/v1/membership)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import GymMembership, User
from app.schemas import MembershipOut, MembershipUpdate
from app.services.membership import (
    build_membership_out,
    get_or_create_membership,
    query_user_memberships,
)

router = APIRouter(prefix="/api/v1/membership", tags=["membership"])


@router.get("", response_model=MembershipOut)
def get_membership(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MembershipOut:
    """Get current user's membership & planner config, auto-creating defaults if absent."""
    plan = get_or_create_membership(db, current_user, auto_migrate_memberships=True)
    memberships = query_user_memberships(db, current_user.id)
    return build_membership_out(plan, memberships)


@router.put("", response_model=MembershipOut)
def update_membership(
    payload: MembershipUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MembershipOut:
    """Replace membership & planner configuration, keeping primary active GymMembership in sync."""
    plan = get_or_create_membership(db, current_user, auto_migrate_memberships=True)
    memberships = query_user_memberships(db, current_user.id)
    owned_membership_ids = {m.id for m in memberships}

    if "favorites" in payload.model_fields_set and payload.favorites is not None:
        for fav in payload.favorites:
            if fav.venue_type == "gym" and fav.membership_id is not None:
                if fav.membership_id not in owned_membership_ids:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Favorite preset references an unknown membership.",
                    )
        plan.favorites = [fav.model_dump() for fav in payload.favorites]

    if "saved_locations" in payload.model_fields_set and payload.saved_locations is not None:
        plan.saved_locations = payload.saved_locations

    if "location_pins" in payload.model_fields_set and payload.location_pins is not None:
        plan.location_pins = [pin.model_dump() for pin in payload.location_pins]

    if (
        "reminder_night_before_time" in payload.model_fields_set
        and payload.reminder_night_before_time is not None
    ):
        plan.reminder_night_before_time = payload.reminder_night_before_time

    if (
        "reminder_same_day_lead_minutes" in payload.model_fields_set
        and payload.reminder_same_day_lead_minutes is not None
    ):
        plan.reminder_same_day_lead_minutes = payload.reminder_same_day_lead_minutes

    plan.is_gym_member = payload.is_gym_member
    plan.gym_name = payload.gym_name
    plan.total_cost = payload.total_cost
    plan.currency = payload.currency
    plan.start_date = payload.start_date
    plan.end_date = payload.end_date
    plan.target_cost_per_visit = payload.target_cost_per_visit
    plan.weekly_goal_days = payload.weekly_goal_days
    plan.planned_sessions = [session.model_dump() for session in payload.planned_sessions]
    plan.inactivity_alert_days = payload.inactivity_alert_days
    plan.rest_mode_until = payload.rest_mode_until

    # Keep primary active GymMembership mirrored with legacy MembershipPlan fields
    primary_active = next((m for m in memberships if m.is_active), None)
    if payload.is_gym_member:
        target_member = primary_active or (memberships[0] if memberships else None)
        if target_member is not None:
            target_member.name = payload.gym_name
            target_member.total_cost = payload.total_cost
            target_member.currency = payload.currency
            target_member.start_date = payload.start_date
            target_member.end_date = payload.end_date
            target_member.target_cost_per_visit = payload.target_cost_per_visit
            target_member.is_active = True
            db.add(target_member)
        else:
            created_member = GymMembership(
                user_id=current_user.id,
                name=payload.gym_name,
                total_cost=payload.total_cost,
                currency=payload.currency,
                start_date=payload.start_date,
                end_date=payload.end_date,
                target_cost_per_visit=payload.target_cost_per_visit,
                locations=[],
                default_category=None,
                is_active=True,
            )
            db.add(created_member)
    else:
        for m in memberships:
            if m.is_active:
                m.is_active = False
                db.add(m)

    db.add(plan)
    db.commit()
    db.refresh(plan)
    updated_memberships = query_user_memberships(db, current_user.id)
    return build_membership_out(plan, updated_memberships)
