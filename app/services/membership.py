"""Membership plan & multi-membership lifecycle helpers."""

from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import CheckIn, GymMembership, MembershipPlan, User
from app.schemas import (
    FavoritePreset,
    GymMembershipOut,
    LocationPin,
    MembershipOut,
    PlannedSession,
    get_user_zoneinfo,
)


def get_user_local_today(user: User) -> date:
    """Return today's date in the user's configured IANA timezone."""
    tz = get_user_zoneinfo(user.timezone)
    return datetime.now(tz).date()


def query_user_memberships(db: Session, user_id: str) -> list[GymMembership]:
    """Fetch all GymMembership rows for a user ordered active-first, then oldest-first."""
    return list(
        db.scalars(
            select(GymMembership)
            .where(GymMembership.user_id == user_id)
            .order_by(
                GymMembership.is_active.desc(),
                GymMembership.created_at.asc(),
                GymMembership.id.asc(),
            )
        ).all()
    )


def ensure_initial_membership(
    db: Session,
    user: User,
    plan: MembershipPlan,
) -> list[GymMembership]:
    """Auto-migrate a v1 MembershipPlan into an initial GymMembership and link unlinked gym check-ins."""
    memberships = query_user_memberships(db, user.id)
    if memberships or not plan.is_gym_member:
        return memberships

    initial = GymMembership(
        user_id=user.id,
        name=plan.gym_name,
        total_cost=plan.total_cost,
        currency=plan.currency,
        start_date=plan.start_date,
        end_date=plan.end_date,
        target_cost_per_visit=plan.target_cost_per_visit,
        locations=[],
        default_category=None,
        is_active=True,
    )
    db.add(initial)
    db.flush()

    db.execute(
        update(CheckIn)
        .where(
            CheckIn.user_id == user.id,
            CheckIn.venue_type == "gym",
            CheckIn.membership_id.is_(None),
        )
        .values(membership_id=initial.id)
    )
    db.commit()
    db.refresh(initial)
    return [initial]


def get_or_create_membership(
    db: Session,
    user: User,
    *,
    auto_migrate_memberships: bool = True,
) -> MembershipPlan:
    """Return the user's membership plan, auto-creating a sensible default if none exists."""
    plan = db.scalar(select(MembershipPlan).where(MembershipPlan.user_id == user.id))
    if plan is None:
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
            saved_locations=[],
            location_pins=[],
            favorites=[],
            reminder_night_before_time="20:00",
            reminder_same_day_lead_minutes=60,
        )
        db.add(plan)
        try:
            db.commit()
            db.refresh(plan)
        except IntegrityError:
            db.rollback()
            existing = db.scalar(select(MembershipPlan).where(MembershipPlan.user_id == user.id))
            if existing is None:
                raise
            plan = existing

    if auto_migrate_memberships:
        ensure_initial_membership(db, user, plan)

    return plan


def list_user_memberships(db: Session, user: User) -> list[GymMembership]:
    """Return user's memberships (active first, then created_at ASC), auto-migrating if needed."""
    plan = get_or_create_membership(db, user, auto_migrate_memberships=True)
    return ensure_initial_membership(db, user, plan)


def get_primary_active_membership(db: Session, user: User) -> GymMembership | None:
    """Return the user's primary active GymMembership, if any."""
    memberships = list_user_memberships(db, user)
    for item in memberships:
        if item.is_active:
            return item
    return None


def sync_plan_from_memberships(
    db: Session,
    plan: MembershipPlan,
    user_id: str,
) -> list[GymMembership]:
    """Synchronize legacy MembershipPlan mirror fields from the primary active GymMembership."""
    memberships = query_user_memberships(db, user_id)
    primary = next((m for m in memberships if m.is_active), None)
    if primary is not None:
        plan.is_gym_member = True
        plan.gym_name = primary.name
        plan.total_cost = primary.total_cost
        plan.currency = primary.currency
        plan.start_date = primary.start_date
        plan.end_date = primary.end_date
        plan.target_cost_per_visit = primary.target_cost_per_visit
    else:
        plan.is_gym_member = False
    db.add(plan)
    return memberships


def build_membership_out(
    plan: MembershipPlan,
    memberships: list[GymMembership],
) -> MembershipOut:
    """Serialize MembershipPlan together with saved_locations, favorites, and memberships."""
    return MembershipOut(
        id=plan.id,
        user_id=plan.user_id,
        is_gym_member=plan.is_gym_member,
        gym_name=plan.gym_name,
        total_cost=plan.total_cost,
        currency=plan.currency,
        start_date=plan.start_date,
        end_date=plan.end_date,
        target_cost_per_visit=plan.target_cost_per_visit,
        weekly_goal_days=plan.weekly_goal_days,
        planned_sessions=[PlannedSession.model_validate(s) for s in (plan.planned_sessions or [])],
        inactivity_alert_days=plan.inactivity_alert_days,
        rest_mode_until=plan.rest_mode_until,
        saved_locations=list(plan.saved_locations or []),
        location_pins=[LocationPin.model_validate(p) for p in (plan.location_pins or [])],
        favorites=[FavoritePreset.model_validate(f) for f in (plan.favorites or [])],
        reminder_night_before_time=plan.reminder_night_before_time or "20:00",
        reminder_same_day_lead_minutes=(
            plan.reminder_same_day_lead_minutes
            if plan.reminder_same_day_lead_minutes is not None
            else 60
        ),
        memberships=[GymMembershipOut.model_validate(m) for m in memberships],
        created_at=plan.created_at,
        updated_at=plan.updated_at,
    )
