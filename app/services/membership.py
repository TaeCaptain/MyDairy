"""Membership plan lifecycle helpers."""

from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import MembershipPlan, User
from app.schemas import get_user_zoneinfo


def get_user_local_today(user: User) -> date:
    """Return today's date in the user's configured IANA timezone."""
    tz = get_user_zoneinfo(user.timezone)
    return datetime.now(tz).date()


def get_or_create_membership(db: Session, user: User) -> MembershipPlan:
    """Return the user's membership plan, auto-creating a sensible default if none exists."""
    plan = db.scalar(select(MembershipPlan).where(MembershipPlan.user_id == user.id))
    if plan is not None:
        return plan

    today = get_user_local_today(user)
    plan = MembershipPlan(
        user_id=user.id,
        is_gym_member=True,
        gym_name="My Gym",
        total_cost=18000.0,
        currency="THB",
        start_date=today,
        end_date=today + timedelta(days=365),
        target_cost_per_visit=150.0,
        weekly_goal_days=3,
        planned_sessions=[],
        inactivity_alert_days=4,
        rest_mode_until=None,
    )
    db.add(plan)
    try:
        db.commit()
        db.refresh(plan)
        return plan
    except IntegrityError:
        db.rollback()
        existing = db.scalar(select(MembershipPlan).where(MembershipPlan.user_id == user.id))
        if existing is None:
            raise
        return existing
