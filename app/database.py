"""SQLAlchemy database engine, session management, and declarative base."""

from __future__ import annotations

from collections.abc import Generator
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import Engine, create_engine, event, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    """Base declarative class for all ORM models."""


def is_supabase_transaction_pooler(url: str) -> bool:
    """Detect Supabase / PgBouncer pooled PostgreSQL URLs requiring prepare_threshold=None.

    Returns True when the URL targets Supabase's pooler host (`*.pooler.supabase.com`),
    uses PgBouncer's transaction pooler port (`6543`), or carries a truthy `pgbouncer`
    query parameter (e.g. `?pgbouncer=true`).
    """
    cleaned = url.strip()
    if not cleaned:
        return False

    parsed = urlsplit(cleaned)
    hostname = (parsed.hostname or "").lower()
    if hostname == "pooler.supabase.com" or hostname.endswith(".pooler.supabase.com"):
        return True

    try:
        port = parsed.port
    except ValueError:
        port = None
    if port == 6543:
        return True

    for key, value in parse_qsl(parsed.query, keep_blank_values=True):
        if key.lower() == "pgbouncer" and value.strip().lower() in {"true", "1", "yes"}:
            return True

    return False


def normalize_database_url(database_url: str) -> str:
    """Normalize PostgreSQL URLs to use psycopg v3 driver and strip unsupported pooler params."""
    url = database_url.strip()
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]

    if url.startswith("postgresql") and "?" in url:
        parsed = urlsplit(url)
        query_items = parse_qsl(parsed.query, keep_blank_values=True)
        filtered_items = [(k, v) for k, v in query_items if k.lower() != "pgbouncer"]
        if len(filtered_items) != len(query_items):
            url = urlunsplit(
                (
                    parsed.scheme,
                    parsed.netloc,
                    parsed.path,
                    urlencode(filtered_items),
                    parsed.fragment,
                )
            )

    return url


def build_engine_kwargs(database_url: str) -> dict[str, object]:
    """Build SQLAlchemy create_engine keyword arguments for SQLite or PostgreSQL."""
    normalized = normalize_database_url(database_url)
    is_sqlite = normalized.startswith("sqlite")

    engine_kwargs: dict[str, object] = {"future": True}
    if is_sqlite:
        engine_kwargs["connect_args"] = {"check_same_thread": False}
    else:
        engine_kwargs["pool_pre_ping"] = True
        engine_kwargs["pool_recycle"] = 300
        if is_supabase_transaction_pooler(database_url):
            engine_kwargs["connect_args"] = {"prepare_threshold": None}

    return engine_kwargs


def create_db_engine(database_url: str) -> Engine:
    """Create a SQLAlchemy engine supporting both SQLite and PostgreSQL."""
    normalized = normalize_database_url(database_url)
    is_sqlite = normalized.startswith("sqlite")
    engine_kwargs = build_engine_kwargs(database_url)

    engine = create_engine(normalized, **engine_kwargs)

    if is_sqlite:
        @event.listens_for(engine, "connect")
        def _enable_sqlite_fk(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

    return engine


settings = get_settings()
engine = create_db_engine(settings.DATABASE_URL)
SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False, expire_on_commit=False)


def _run_lightweight_migrations(resolved_engine: Engine) -> None:
    """Idempotently add v2 columns and indexes to pre-existing SQLite/PostgreSQL schemas."""
    inspector = inspect(resolved_engine)
    table_names = set(inspector.get_table_names())
    is_postgres = resolved_engine.dialect.name == "postgresql"
    json_default = "'[]'::json" if is_postgres else "'[]'"

    statements: list[str] = []

    if "membership_plans" in table_names:
        plan_cols = {col["name"] for col in inspector.get_columns("membership_plans")}
        if "saved_locations" not in plan_cols:
            statements.append(
                f"ALTER TABLE membership_plans ADD COLUMN saved_locations JSON NOT NULL DEFAULT {json_default}"
            )
        if "location_pins" not in plan_cols:
            statements.append(
                "ALTER TABLE membership_plans ADD COLUMN location_pins JSON NOT NULL DEFAULT '[]'::json"
                if is_postgres
                else "ALTER TABLE membership_plans ADD COLUMN location_pins JSON NOT NULL DEFAULT '[]'"
            )
        if "favorites" not in plan_cols:
            statements.append(
                f"ALTER TABLE membership_plans ADD COLUMN favorites JSON NOT NULL DEFAULT {json_default}"
            )
        if "reminder_night_before_time" not in plan_cols:
            statements.append(
                "ALTER TABLE membership_plans ADD COLUMN reminder_night_before_time VARCHAR(5) NOT NULL DEFAULT '20:00'"
            )
        if "reminder_same_day_lead_minutes" not in plan_cols:
            statements.append(
                "ALTER TABLE membership_plans ADD COLUMN reminder_same_day_lead_minutes INTEGER NOT NULL DEFAULT 60"
            )

    if "checkins" in table_names:
        checkin_cols = {col["name"] for col in inspector.get_columns("checkins")}
        if "membership_id" not in checkin_cols:
            statements.append(
                "ALTER TABLE checkins ADD COLUMN membership_id VARCHAR(36) NULL "
                "REFERENCES gym_memberships(id) ON DELETE SET NULL"
            )
        if "latitude" not in checkin_cols:
            statements.append(
                "ALTER TABLE checkins ADD COLUMN latitude DOUBLE PRECISION NULL"
                if is_postgres
                else "ALTER TABLE checkins ADD COLUMN latitude REAL NULL"
            )
        if "longitude" not in checkin_cols:
            statements.append(
                "ALTER TABLE checkins ADD COLUMN longitude DOUBLE PRECISION NULL"
                if is_postgres
                else "ALTER TABLE checkins ADD COLUMN longitude REAL NULL"
            )

        existing_indexes = {idx["name"] for idx in inspector.get_indexes("checkins")}
        if "ix_checkins_membership_id" not in existing_indexes:
            statements.append(
                "CREATE INDEX IF NOT EXISTS ix_checkins_membership_id ON checkins (membership_id)"
            )
        if "ix_checkins_user_membership_date" not in existing_indexes:
            statements.append(
                "CREATE INDEX IF NOT EXISTS ix_checkins_user_membership_date "
                "ON checkins (user_id, membership_id, checkin_date)"
            )

    if statements:
        with resolved_engine.begin() as conn:
            for stmt in statements:
                conn.execute(text(stmt))


def init_db(target_engine: Engine | None = None) -> None:
    """Create database tables if they do not yet exist and apply safe v2 migrations."""
    # Import models so metadata is populated before create_all.
    import app.models  # noqa: F401

    resolved_engine = target_engine or engine
    Base.metadata.create_all(bind=resolved_engine)
    _run_lightweight_migrations(resolved_engine)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
