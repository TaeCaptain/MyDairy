"""Analytics summary routes (/api/v1/analytics)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import User
from app.schemas import AnalyticsSummary
from app.services.analytics import compute_analytics_summary

router = APIRouter(prefix="/api/v1/analytics", tags=["analytics"])


@router.get("/summary", response_model=AnalyticsSummary)
def get_analytics_summary(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AnalyticsSummary:
    """Return membership ROI, consistency streaks, category breakdown, trends, heatmap, and smart alerts."""
    return compute_analytics_summary(db=db, user=current_user)
