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
ReminderMode = Literal["same_day", "night_before", "both", "none"]
PlanStatus = Literal["planned", "completed", "skipped"]

HHMM_PATTERN = r"^([01]\d|2[0-3]):[0-5]\d$"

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

THAI_CATEGORY_LABELS: dict[str, str] = {
    "weight_training": "เวทเทรนนิ่ง",
    "running": "วิ่ง",
    "cardio": "คาร์ดิโอ / HIIT",
    "class": "คลาส / โยคะ",
    "swimming": "ว่ายน้ำ",
    "climbing": "ปีนผา",
    "outdoor_sport": "กีฬากลางแจ้ง",
}

THAI_VENUE_LABELS: dict[str, str] = {
    "gym": "ในยิม",
    "non_gym": "นอกยิม",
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
# Shared Text / List Normalizers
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


def _clean_locations(locations: list[str]) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in locations:
        loc = raw.strip()
        if not loc:
            continue
        if len(loc) > 120:
            raise ValueError("Each location must be at most 120 characters")
        key = loc.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(loc)
    return cleaned


# ---------------------------------------------------------------------------
# Membership, Multi-Membership, Favorites & Planner Schemas
# ---------------------------------------------------------------------------


class LocationPin(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    latitude: float = Field(..., ge=-90.0, le=90.0, allow_inf_nan=False)
    longitude: float = Field(..., ge=-180.0, le=180.0, allow_inf_nan=False)
    address: str | None = Field(default=None, max_length=240)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("name must not be blank")
        return cleaned

    @field_validator("address")
    @classmethod
    def strip_address(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


def _clean_location_pins(pins: list[LocationPin]) -> list[LocationPin]:
    cleaned: list[LocationPin] = []
    seen: set[str] = set()
    for pin in pins:
        key = pin.name.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(pin)
    return cleaned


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


class FavoritePreset(BaseModel):
    id: str = Field(
        default_factory=lambda: str(uuid.uuid4()),
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9_-]{1,64}$",
    )
    label: str = Field(..., min_length=1, max_length=80)
    venue_type: VenueType = "gym"
    membership_id: str | None = Field(default=None, max_length=36)
    category: WorkoutCategory = "weight_training"
    location_name: str | None = Field(default=None, max_length=120)
    duration_minutes: int | None = Field(default=None, ge=1, le=1440)
    workout_tags: list[str] = Field(default_factory=list, max_length=20)
    note: str | None = Field(default=None, max_length=500)

    @field_validator("label")
    @classmethod
    def strip_label(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("label must not be blank")
        return cleaned

    @field_validator("membership_id", "location_name", "note")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("workout_tags")
    @classmethod
    def normalize_tags(cls, value: list[str]) -> list[str]:
        return _clean_tags(value)

    @model_validator(mode="after")
    def enforce_non_gym_membership(self) -> FavoritePreset:
        if self.venue_type == "non_gym":
            self.membership_id = None
        return self


class GymMembershipCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    total_cost: float = Field(..., ge=0, allow_inf_nan=False)
    currency: str = Field(default="THB", min_length=1, max_length=8)
    start_date: date
    end_date: date
    target_cost_per_visit: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    locations: list[str] = Field(default_factory=list, max_length=50)
    default_category: WorkoutCategory | None = None
    is_active: bool = True

    @field_validator("name", "currency")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field must not be blank")
        return cleaned

    @field_validator("locations")
    @classmethod
    def normalize_locations(cls, value: list[str]) -> list[str]:
        return _clean_locations(value)

    @model_validator(mode="after")
    def validate_date_range(self) -> GymMembershipCreate:
        if self.end_date < self.start_date:
            raise ValueError("end_date must be greater than or equal to start_date")
        return self


class GymMembershipUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    total_cost: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    currency: str | None = Field(default=None, min_length=1, max_length=8)
    start_date: date | None = None
    end_date: date | None = None
    target_cost_per_visit: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    locations: list[str] | None = Field(default=None, max_length=50)
    default_category: WorkoutCategory | None = None
    is_active: bool | None = None

    @field_validator("name", "currency")
    @classmethod
    def strip_optional_required_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field must not be blank")
        return cleaned

    @field_validator("locations")
    @classmethod
    def normalize_locations(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _clean_locations(value)

    @model_validator(mode="after")
    def validate_date_range(self) -> GymMembershipUpdate:
        if self.start_date is not None and self.end_date is not None and self.end_date < self.start_date:
            raise ValueError("end_date must be greater than or equal to start_date")
        return self


class GymMembershipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    name: str
    total_cost: float
    currency: str
    start_date: date
    end_date: date
    target_cost_per_visit: float | None
    locations: list[str]
    default_category: WorkoutCategory | None
    is_active: bool
    created_at: datetime
    updated_at: datetime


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
    saved_locations: list[str] | None = Field(default=None, max_length=50)
    location_pins: list[LocationPin] | None = Field(default=None, max_length=100)
    favorites: list[FavoritePreset] | None = Field(default=None, max_length=30)
    reminder_night_before_time: str | None = Field(
        default=None,
        pattern=HHMM_PATTERN,
        description="24h HH:MM for night-before reminder",
    )
    reminder_same_day_lead_minutes: int | None = Field(default=None, ge=0, le=720)

    @field_validator("gym_name", "currency")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field must not be blank")
        return cleaned

    @field_validator("saved_locations")
    @classmethod
    def normalize_saved_locations(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _clean_locations(value)

    @field_validator("location_pins")
    @classmethod
    def normalize_location_pins(cls, value: list[LocationPin] | None) -> list[LocationPin] | None:
        if value is None:
            return None
        return _clean_location_pins(value)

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
    saved_locations: list[str] = Field(default_factory=list)
    location_pins: list[LocationPin] = Field(default_factory=list)
    favorites: list[FavoritePreset] = Field(default_factory=list)
    reminder_night_before_time: str = "20:00"
    reminder_same_day_lead_minutes: int = 60
    memberships: list[GymMembershipOut] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Check-In Schemas
# ---------------------------------------------------------------------------


class CheckInCreate(BaseModel):
    client_uuid: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9_-]{1,64}$",
    )
    checkin_date: date | None = None
    venue_type: VenueType = "gym"
    membership_id: str | None = Field(default=None, max_length=36)
    category: WorkoutCategory = "weight_training"
    location_name: str | None = Field(default=None, max_length=120)
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0, allow_inf_nan=False)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0, allow_inf_nan=False)
    workout_tags: list[str] = Field(default_factory=list, max_length=20)
    duration_minutes: int | None = Field(default=None, gt=0, le=1440)
    note: str | None = Field(default=None, max_length=1000)

    @field_validator("membership_id", "location_name", "note")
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

    @model_validator(mode="after")
    def validate_coordinates_pair(self) -> CheckInCreate:
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must both be provided or both be null")
        return self


class CheckInUpdate(BaseModel):
    checkin_date: date | None = None
    venue_type: VenueType | None = None
    membership_id: str | None = Field(default=None, max_length=36)
    category: WorkoutCategory | None = None
    location_name: str | None = Field(default=None, max_length=120)
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0, allow_inf_nan=False)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0, allow_inf_nan=False)
    workout_tags: list[str] | None = Field(default=None, max_length=20)
    duration_minutes: int | None = Field(default=None, gt=0, le=1440)
    note: str | None = Field(default=None, max_length=1000)

    @field_validator("membership_id", "location_name", "note")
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

    @model_validator(mode="after")
    def validate_coordinates_pair(self) -> CheckInUpdate:
        lat_set = "latitude" in self.model_fields_set
        lng_set = "longitude" in self.model_fields_set
        if lat_set != lng_set:
            raise ValueError("latitude and longitude must both be provided or both be null")
        if lat_set and lng_set and (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must both be provided or both be null")
        return self


class CheckInOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    client_uuid: str
    checkin_date: date
    venue_type: VenueType
    membership_id: str | None = None
    membership_name: str | None = None
    category: WorkoutCategory
    location_name: str | None
    latitude: float | None = None
    longitude: float | None = None
    workout_tags: list[str]
    duration_minutes: int | None
    note: str | None
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Scheduled Future Workout Plan Schemas (v2.1)
# ---------------------------------------------------------------------------


class ScheduledPlanCreate(BaseModel):
    plan_date: date
    plan_time: str = Field(default="18:00", pattern=HHMM_PATTERN, description="24h HH:MM")
    venue_type: VenueType = "gym"
    membership_id: str | None = Field(default=None, max_length=36)
    category: WorkoutCategory = "weight_training"
    location_name: str | None = Field(default=None, max_length=120)
    duration_minutes: int | None = Field(default=None, ge=1, le=1440)
    workout_tags: list[str] = Field(default_factory=list, max_length=20)
    note: str | None = Field(default=None, max_length=1000)
    reminder_mode: ReminderMode = "both"

    @field_validator("membership_id", "location_name", "note")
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

    @model_validator(mode="after")
    def enforce_non_gym_membership(self) -> ScheduledPlanCreate:
        if self.venue_type == "non_gym":
            self.membership_id = None
        return self


class ScheduledPlanUpdate(BaseModel):
    plan_date: date | None = None
    plan_time: str | None = Field(default=None, pattern=HHMM_PATTERN, description="24h HH:MM")
    venue_type: VenueType | None = None
    membership_id: str | None = Field(default=None, max_length=36)
    category: WorkoutCategory | None = None
    location_name: str | None = Field(default=None, max_length=120)
    duration_minutes: int | None = Field(default=None, ge=1, le=1440)
    workout_tags: list[str] | None = Field(default=None, max_length=20)
    note: str | None = Field(default=None, max_length=1000)
    reminder_mode: ReminderMode | None = None
    status: PlanStatus | None = None

    @field_validator("membership_id", "location_name", "note")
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

    @field_validator("status")
    @classmethod
    def reject_direct_completed(cls, value: PlanStatus | None) -> PlanStatus | None:
        if value == "completed":
            raise ValueError(
                "Use POST /api/v1/plans/{plan_id}/checkin to mark a scheduled plan as completed."
            )
        return value


class ScheduledPlanCheckInRequest(BaseModel):
    client_uuid: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9_-]{1,64}$",
    )
    checkin_date: date | None = None
    venue_type: VenueType | None = None
    membership_id: str | None = Field(default=None, max_length=36)
    category: WorkoutCategory | None = None
    location_name: str | None = Field(default=None, max_length=120)
    duration_minutes: int | None = Field(default=None, ge=1, le=1440)
    workout_tags: list[str] | None = Field(default=None, max_length=20)
    note: str | None = Field(default=None, max_length=1000)

    @field_validator("membership_id", "location_name", "note")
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


class ScheduledPlanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    plan_date: date
    plan_time: str
    venue_type: VenueType
    membership_id: str | None = None
    membership_name: str | None = None
    category: WorkoutCategory
    location_name: str | None
    duration_minutes: int | None
    workout_tags: list[str]
    note: str | None
    reminder_mode: ReminderMode
    status: PlanStatus
    completed_checkin_id: str | None = None
    created_at: datetime
    updated_at: datetime


class ScheduledPlanCheckInOut(BaseModel):
    plan: ScheduledPlanOut
    checkin: CheckInOut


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


class MembershipRoiOut(BaseModel):
    membership_id: str
    name: str
    is_active: bool
    locations: list[str]
    default_category: WorkoutCategory | None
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
    monthly_trend: list[MonthlyTrendItem]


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


class MapLocationSummary(BaseModel):
    key: str
    name: str
    latitude: float
    longitude: float
    address: str | None = None
    total_visits: int
    gym_visits: int
    non_gym_visits: int
    top_category: WorkoutCategory | None = None
    categories: dict[str, int] = Field(default_factory=dict)
    membership_ids: list[str] = Field(default_factory=list)
    membership_names: list[str] = Field(default_factory=list)
    last_visit_date: date | None = None


class UnpinnedLocationSummary(BaseModel):
    name: str
    total_visits: int
    gym_visits: int
    non_gym_visits: int
    last_visit_date: date | None = None


class AnalyticsSummary(BaseModel):
    as_of_date: date
    timezone: str
    membership_roi: MembershipROISummary
    memberships_roi: list[MembershipRoiOut] = Field(default_factory=list)
    overall_stats: OverallStatsSummary
    category_breakdown: list[CategoryBreakdownItem]
    monthly_trend: list[MonthlyTrendItem]
    heatmap: list[HeatmapDayItem]
    heatmap_start_date: date
    heatmap_end_date: date
    smart_alerts: list[SmartAlertItem]
    map_locations: list[MapLocationSummary] = Field(default_factory=list)
    unpinned_locations: list[UnpinnedLocationSummary] = Field(default_factory=list)


AnalyticsSummaryOut = AnalyticsSummary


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
    schema_version: int = 2
    exported_at: datetime
    user: UserOut
    membership: MembershipOut
    memberships: list[GymMembershipOut] = Field(default_factory=list)
    saved_locations: list[str] = Field(default_factory=list)
    location_pins: list[LocationPin] = Field(default_factory=list)
    favorites: list[FavoritePreset] = Field(default_factory=list)
    checkins: list[CheckInOut]
    scheduled_plans: list[ScheduledPlanOut] = Field(default_factory=list)
