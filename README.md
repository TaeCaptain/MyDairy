# MyGym Diary

Dual-venue gym membership ROI & workout consistency tracker built with FastAPI, SQLAlchemy 2, and Pydantic v2.

## Features

- **Multi-Device Auth (`/api/v1/auth`)**: Email + password registration/login using Python stdlib `hashlib.scrypt` + JWT Bearer tokens with strict per-user data isolation.
- **Membership & Planner Config (`/api/v1/membership`)**: Supports both 1-year gym members and non-members (`is_gym_member`), weekly workout goals, planned sessions, inactivity alert thresholds, and rest mode.
- **Dual-Venue Check-Ins (`/api/v1/checkins`)**: Distinguishes `"gym"` (counts toward gym membership ROI) from `"non_gym"` (outdoor/home workouts — counted toward overall consistency & category stats without diluting gym cost/visit) across 7 workout categories, with idempotent `client_uuid` syncing.
- **Analytics & Smart Alerts (`/api/v1/analytics/summary`)**: Timezone-aware cost-per-visit ROI, next-visit savings, annual pace projection, weekly streaks (with rest mode protection), 7-category breakdown, 12-month trend, 365-day heatmap, and actionable smart alerts.
- **Calendar & Export (`/api/v1/calendar`, `/api/v1/export`)**: RFC 5545 `.ics` export with weekly recurrence and 30-minute alarms, Google Calendar template URLs, JSON full backup, and Excel-ready UTF-8 BOM CSV export.

## Quickstart

```bash
# 1. Create virtual environment & install dependencies
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
# Optional PostgreSQL driver:
# .venv/bin/pip install -e ".[postgres]"

# 2. Configure environment
cp .env.example .env

# 3. Run API server
.venv/bin/uvicorn app.main:app --reload --port 8000

# 4. Run test suite
.venv/bin/pytest -v
```

## Cloud Deployment & iPhone PWA

MyGym Diary is ready for containerized cloud deployment with **Supabase PostgreSQL** (including Session Pooler `:5432` and Transaction Pooler `:6543`) on **Render** (`render.yaml`) or **Railway** (`railway.json`) via the included `Dockerfile`.

- **Step-by-step Thai Deployment & iPhone Safari PWA Guide:** See [`DEPLOY_IPHONE_CLOUD.md`](./DEPLOY_IPHONE_CLOUD.md)
- **Container Health Check:** `GET /api/v1/health` → `{"status": "ok", "database": "connected"}`
