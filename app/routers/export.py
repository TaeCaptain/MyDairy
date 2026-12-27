"""Data backup and export routes (/api/v1/export)."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import CheckIn, User
from app.schemas import CheckInOut, ExportBackupOut, MembershipOut, UserOut
from app.services.calendar_export import build_checkins_csv
from app.services.membership import get_or_create_membership

router = APIRouter(prefix="/api/v1/export", tags=["export"])


@router.get("/json", response_model=ExportBackupOut)
def export_json_backup(
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExportBackupOut:
    """Export full user profile, membership config, and check-ins as JSON."""
    plan = get_or_create_membership(db, current_user)
    checkins = db.scalars(
        select(CheckIn)
        .where(CheckIn.user_id == current_user.id)
        .order_by(CheckIn.checkin_date.desc(), CheckIn.created_at.desc())
    ).all()

    response.headers["Content-Disposition"] = 'attachment; filename="mygym-diary-backup.json"'
    return ExportBackupOut(
        exported_at=datetime.now(UTC),
        user=UserOut.model_validate(current_user),
        membership=MembershipOut.model_validate(plan),
        checkins=[CheckInOut.model_validate(item) for item in checkins],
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
