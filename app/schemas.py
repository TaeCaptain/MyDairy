"""Pydantic request and response schemas for MyGym Diary API."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

VenueType = Literal["gym", "non_gym"]
WorkoutCategory = Literal[
    "weight_training",
    "running",
    "cardio",
    "class",
    "swimming",
    "climbing",
    "outdoor_sport",
]
AlertSeverity = Literal["info", "warning", "success"]

ALL_CATEGORIES: tuple[WorkoutCategory, ...] = (
    "weight_training",
    "running",
    "cardio",
    "class",
    "swimming",
    "climbing",
    "outdoor_sport",
)

CATEGORY_LABELS: dict[str, str] = {
    "weight_training": "Weight Training",
    "running": "Running",
    "cardio": "Cardio",
    "class": "Group Class",
    "swimming": "Swimming",
    "climbing": "Climbing",
    "outdoor_sport": "Outdoor Sport",
}

VENUE_LABELS: dict[str, str] = {
    "gym": "Gym",
    "non_gym": "Non-Gym",
}


def validate_timezone_name(value: str) -> str:
    cleaned = value.strip()
    try:
        ZoneInfo(cleaned)
    except ZoneInfoNotFoundError as exc:
        raise ValueError(f"Unknown IANA timezone: {cleaned}") from exc
    return cleaned


def get_user_zoneinfo(timezone_name: str | None) -> ZoneInfo:
    if timezone_name:
        try:
            return ZoneInfo(timezone_name)
        except ZoneInfoNotFoundError:
            pass
    return ZoneInfo("UTC")


# ---------------------------------------------------------------------------
# Auth & User Schemas
# ---------------------------------------------------------------------------


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)
    display_name: str = Field(..., min_length=1, max_length=100)
    timezone: str = Field(default="Asia/Bangkok", max_length=64)

    @field_validator("display_name")
    @classmethod
    def strip_display_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("display_name must not be blank")
        return cleaned

    @field_validator("timezone")
    @classmethod
    def validate_tz(cls, value: str) -> str:
        return validate_timezone_name(value)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=1, max_length=128)


class UserUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=100)
    timezone: str | None = Field(default=None, max_length=64)

    @field_validator("display_name")
    @classmethod
    def strip_display_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("display_name must not be blank")
        return cleaned

    @field_validator("timezone")
    @classmethod
    def validate_tz(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return validate_timezone_name(value)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    email: str
    display_name: str
    timezone: str
    created_at: datetime


class AuthResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    user: UserOut


# ---------------------------------------------------------------------------
# Membership & Planner Schemas
# ---------------------------------------------------------------------------


class PlannedSession(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()), min_length=1, max_length=64)
    weekday: int = Field(..., ge=0, le=6, description="0=Mon .. 6=Sun")
    venue_type: VenueType = "gym"
    category: WorkoutCategory = "weight_training"
    time: str = Field(..., pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="24h HH:MM")
    location: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=300)

    @field_validator("location", "note")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class MembershipUpdate(BaseModel):
    is_gym_member: bool = True
    gym_name: str = Field(default="My Gym", min_length=1, max_length=120)
    total_cost: float = Field(..., ge=0, allow_inf_nan=False)
    currency: str = Field(default="THB", min_length=1, max_length=10)
    start_date: date
    end_date: date
    target_cost_per_visit: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    weekly_goal_days: int = Field(..., ge=1, le=7)
    planned_sessions: list[PlannedSession] = Field(default_factory=list, max_length=50)
    inactivity_alert_days: int = Field(..., ge=1, le=30)
    rest_mode_until: date | None = None

    @field_validator("gym_name", "currency")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field must not be blank")
        return cleaned

    @model_validator(mode="after")
    def validate_date_range(self) -> MembershipUpdate:
        if self.end_date < self.start_date:
            raise ValueError("end_date must be greater than or equal to start_date")
        return self


class MembershipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    is_gym_member: bool
    gym_name: str
    total_cost: float
    currency: str
    start_date: date
    end_date: date
    target_cost_per_visit: float | None
    weekly_goal_days: int
    planned_sessions: list[PlannedSession]
    inactivity_alert_days: int
    rest_mode_until: date | None
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Check-In Schemas
# ---------------------------------------------------------------------------


def _clean_tags(tags: list[str]) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in tags:
        tag = raw.strip()
        if not tag:
            continue
        if len(tag) > 40:
            raise ValueError("Each workout tag must be at most 40 characters")
        key = tag.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(tag)
    return cleaned


class CheckInCreate(BaseModel):
    client_uuid: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9_-]{1,64}$",
    )
    checkin_date: date | None = None
    venue_type: VenueType = "gym"
    category: WorkoutCategory = "weight_training"
    location_name: str | None = Field(default=None, max_length=120)
    workout_tags: list[str] = Field(default_factory=list, max_length=20)
    duration_minutes: int | None = Field(default=None, gt=0, le=1440)
    note: str | None = Field(default=None, max_length=1000)

    @field_validator("location_name", "note")
    @classmethod
    def strip_optional(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("workout_tags")
    @classmethod
    def normalize_tags(cls, value: list[str]) -> list[str]:
        return _clean_tags(value)


class CheckInUpdate(BaseModel):
    checkin_date: date | None = None
    venue_type: VenueType | None = None
    category: WorkoutCategory | None = None
    location_name: str | None = Field(default=None, max_length=120)
    workout_tags: list[str] | None = Field(default=None, max_length=20)
    duration_minutes: int | None = Field(default=None, gt=0, le=1440)
    note: str | None = Field(default=None, max_length=1000)

    @field_validator("location_name", "note")
    @classmethod
    def strip_optional(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("workout_tags")
    @classmethod
    def normalize_tags(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _clean_tags(value)


class CheckInOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    client_uuid: str
    checkin_date: date
    venue_type: VenueType
    category: WorkoutCategory
    location_name: str | None
    workout_tags: list[str]
    duration_minutes: int | None
    note: str | None
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Analytics Schemas
# ---------------------------------------------------------------------------


class MembershipROISummary(BaseModel):
    is_gym_member: bool
    gym_name: str
    total_cost: float
    currency: str
    start_date: date
    end_date: date
    target_cost_per_visit: float | None
    gym_visits_in_period: int
    current_cost_per_visit: float | None
    next_visit_cost_per_visit: float
    savings_on_next_visit: float | None
    target_visits_needed: int | None
    visits_remaining_to_target: int | None
    days_total: int
    days_elapsed: int
    days_remaining: int
    time_progress_pct: float
    visit_progress_pct: float | None
    projected_annual_visits: float | None
    projected_cost_per_visit: float | None
    required_weekly_gym_pace: float | None


class OverallStatsSummary(BaseModel):
    total_workouts: int
    gym_workouts: int
    non_gym_workouts: int
    checked_in_today: bool
    today_checkins_count: int
    this_week_total: int
    this_week_gym: int
    this_week_non_gym: int
    weekly_goal_days: int
    weekly_goal_met: bool
    weekly_streak: int
    days_since_last_workout: int | None
    is_rest_mode_active: bool


class CategoryBreakdownItem(BaseModel):
    category: WorkoutCategory
    total_count: int
    gym_count: int
    non_gym_count: int
    percentage: float


class MonthlyTrendItem(BaseModel):
    month: str
    total_count: int
    gym_count: int
    non_gym_count: int
    cumulative_gym_visits: int
    cumulative_cost_per_visit: float | None


class HeatmapDayItem(BaseModel):
    date: date
    count: int
    gym_count: int
    non_gym_count: int
    categories: list[WorkoutCategory]


class SmartAlertItem(BaseModel):
    id: str
    type: str
    severity: AlertSeverity
    title: str
    message: str


class AnalyticsSummary(BaseModel):
    as_of_date: date
    timezone: str
    membership_roi: MembershipROISummary
    overall_stats: OverallStatsSummary
    category_breakdown: list[CategoryBreakdownItem]
    monthly_trend: list[MonthlyTrendItem]
    heatmap: list[HeatmapDayItem]
    heatmap_start_date: date
    heatmap_end_date: date
    smart_alerts: list[SmartAlertItem]


# ---------------------------------------------------------------------------
# Calendar & Export Schemas
# ---------------------------------------------------------------------------


class GoogleCalendarLinkItem(BaseModel):
    session_id: str
    weekday: int
    title: str
    venue_type: VenueType
    category: WorkoutCategory
    time: str
    location: str | None
    google_calendar_url: str


class ExportBackupOut(BaseModel):
    exported_at: datetime
    user: UserOut
    membership: MembershipOut
    checkins: list[CheckInOut]
