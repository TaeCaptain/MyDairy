"""SQLAlchemy database engine, session management, and declarative base."""

from __future__ import annotations

from collections.abc import Generator
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import Engine, create_engine, event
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


def init_db(target_engine: Engine | None = None) -> None:
    """Create database tables if they do not yet exist."""
    # Import models so metadata is populated before create_all.
    import app.models  # noqa: F401

    Base.metadata.create_all(bind=target_engine or engine)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
