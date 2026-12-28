"""Data backup and export routes (/api/v1/export)."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.deps import get_current_user
from app.models import CheckIn, ScheduledPlan, User
from app.schemas import (
    CheckInOut,
    ExportBackupOut,
    FavoritePreset,
    GymMembershipOut,
    LocationPin,
    ScheduledPlanOut,
    UserOut,
)
from app.services.calendar_export import build_checkins_csv
from app.services.membership import (
    build_membership_out,
    get_or_create_membership,
    query_user_memberships,
)

router = APIRouter(prefix="/api/v1/export", tags=["export"])


@router.get("/json", response_model=ExportBackupOut)
def export_json_backup(
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExportBackupOut:
    """Export full user profile, memberships, saved locations, favorites, and check-ins as JSON v2."""
    plan = get_or_create_membership(db, current_user, auto_migrate_memberships=True)
    memberships = query_user_memberships(db, current_user.id)
    checkins = db.scalars(
        select(CheckIn)
        .options(joinedload(CheckIn.membership))
        .where(CheckIn.user_id == current_user.id)
        .order_by(CheckIn.checkin_date.desc(), CheckIn.created_at.desc())
    ).all()
    scheduled_plans = db.scalars(
        select(ScheduledPlan)
        .options(joinedload(ScheduledPlan.membership))
        .where(ScheduledPlan.user_id == current_user.id)
        .order_by(
            ScheduledPlan.plan_date.asc(),
            ScheduledPlan.plan_time.asc(),
            ScheduledPlan.created_at.asc(),
        )
    ).all()

    response.headers["Content-Disposition"] = 'attachment; filename="mygym-diary-backup.json"'
    return ExportBackupOut(
        schema_version=2,
        exported_at=datetime.now(UTC),
        user=UserOut.model_validate(current_user),
        membership=build_membership_out(plan, memberships),
        memberships=[GymMembershipOut.model_validate(m) for m in memberships],
        saved_locations=list(plan.saved_locations or []),
        location_pins=[LocationPin.model_validate(p) for p in (plan.location_pins or [])],
        favorites=[FavoritePreset.model_validate(f) for f in (plan.favorites or [])],
        checkins=[CheckInOut.model_validate(item) for item in checkins],
        scheduled_plans=[ScheduledPlanOut.model_validate(item) for item in scheduled_plans],
    )


@router.get("/csv")
def export_csv_checkins(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Export all user check-ins as UTF-8 with BOM CSV (Excel & Thai-text compatible)."""
    checkins = list(
        db.scalars(
            select(CheckIn)
            .options(joinedload(CheckIn.membership))
            .where(CheckIn.user_id == current_user.id)
            .order_by(CheckIn.checkin_date.desc(), CheckIn.created_at.desc())
        ).all()
    )
    csv_bytes = build_checkins_csv(checkins)
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="mygym-diary-checkins.csv"',
        },
    )
