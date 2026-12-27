"""Membership & workout planner configuration routes (/api/v1/membership)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import User
from app.schemas import MembershipOut, MembershipUpdate
from app.services.membership import get_or_create_membership

router = APIRouter(prefix="/api/v1/membership", tags=["membership"])


@router.get("", response_model=MembershipOut)
def get_membership(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MembershipOut:
    """Get current user's membership & planner config, auto-creating defaults if absent."""
    plan = get_or_create_membership(db, current_user)
    return MembershipOut.model_validate(plan)


@router.put("", response_model=MembershipOut)
def update_membership(
    payload: MembershipUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MembershipOut:
    """Replace all fields of the current user's membership & planner configuration."""
    plan = get_or_create_membership(db, current_user)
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

    db.add(plan)
    db.commit()
    db.refresh(plan)
    return MembershipOut.model_validate(plan)
