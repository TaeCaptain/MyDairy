"""SQLAlchemy ORM models for MyGym Diary."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _uuid_str() -> str:
    return str(uuid.uuid4())


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid_str)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    display_name: Mapped[str] = mapped_column(String(100), nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="Asia/Bangkok")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    membership: Mapped[MembershipPlan | None] = relationship(
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
    )
    checkins: Mapped[list[CheckIn]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )


class MembershipPlan(Base):
    __tablename__ = "membership_plans"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid_str)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        index=True,
        nullable=False,
    )
    is_gym_member: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    gym_name: Mapped[str] = mapped_column(String(120), default="My Gym", nullable=False)
    total_cost: Mapped[float] = mapped_column(Float, default=18000.0, nullable=False)
    currency: Mapped[str] = mapped_column(String(10), default="THB", nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date] = mapped_column(Date, nullable=False)
    target_cost_per_visit: Mapped[float | None] = mapped_column(Float, nullable=True, default=150.0)
    weekly_goal_days: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    planned_sessions: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list, nullable=False)
    inactivity_alert_days: Mapped[int] = mapped_column(Integer, default=4, nullable=False)
    rest_mode_until: Mapped[date | None] = mapped_column(Date, nullable=True, default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="membership")


class CheckIn(Base):
    __tablename__ = "checkins"
    __table_args__ = (
        UniqueConstraint("user_id", "client_uuid", name="uq_checkins_user_client_uuid"),
        Index("ix_checkins_user_date", "user_id", "checkin_date"),
        Index("ix_checkins_user_venue_date", "user_id", "venue_type", "checkin_date"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid_str)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    client_uuid: Mapped[str] = mapped_column(String(64), nullable=False)
    checkin_date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    venue_type: Mapped[str] = mapped_column(String(20), nullable=False, default="gym")
    category: Mapped[str] = mapped_column(String(32), nullable=False, default="weight_training")
    location_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    workout_tags: Mapped[list[str]] = mapped_column(JSON, default=list, nullable=False)
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="checkins")
