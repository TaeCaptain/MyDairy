"""Tests for authentication, profile updates, health check, and user isolation."""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.database import create_db_engine, get_db
from app.main import CONTENT_SECURITY_POLICY, create_app
from app.security import DUMMY_PASSWORD_HASH, SCRYPT_N, hash_password, verify_password
from tests.conftest import auth_headers, register_user


def test_health_endpoint(client: TestClient) -> None:
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "database": "connected"}


def test_register_login_and_me_flow(client: TestClient) -> None:
    reg = register_user(
        client,
        email="User.One@Example.com",
        password="MySecurePassword99",
        display_name="Phut Gym",
        timezone="Asia/Bangkok",
    )
    assert reg["token_type"] == "bearer"
    assert reg["access_token"]
    assert reg["user"]["email"] == "user.one@example.com"
    assert reg["user"]["display_name"] == "Phut Gym"
    assert reg["user"]["timezone"] == "Asia/Bangkok"

    # Duplicate email (different casing) returns 409
    dup = client.post(
        "/api/v1/auth/register",
        json={
            "email": "user.one@example.com",
            "password": "AnotherPassword99",
            "display_name": "Duplicate",
        },
    )
    assert dup.status_code == 409

    # Login succeeds
    login_res = client.post(
        "/api/v1/auth/login",
        json={"email": "USER.ONE@example.com", "password": "MySecurePassword99"},
    )
    assert login_res.status_code == 200
    token = login_res.json()["access_token"]

    # GET /me returns profile
    me_res = client.get("/api/v1/auth/me", headers=auth_headers(token))
    assert me_res.status_code == 200
    assert me_res.json()["email"] == "user.one@example.com"

    # PATCH /me updates display_name and timezone
    patch_res = client.patch(
        "/api/v1/auth/me",
        headers=auth_headers(token),
        json={"display_name": "Phut Updated", "timezone": "Asia/Tokyo"},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["display_name"] == "Phut Updated"
    assert patch_res.json()["timezone"] == "Asia/Tokyo"


def test_auth_validation_and_rejection(client: TestClient) -> None:
    # Password < 8 chars
    short_pw = client.post(
        "/api/v1/auth/register",
        json={
            "email": "short@example.com",
            "password": "1234567",
            "display_name": "Short PW",
        },
    )
    assert short_pw.status_code == 422

    # Invalid IANA timezone
    bad_tz = client.post(
        "/api/v1/auth/register",
        json={
            "email": "badtz@example.com",
            "password": "ValidPassword123",
            "display_name": "Bad TZ",
            "timezone": "Mars/Olympus",
        },
    )
    assert bad_tz.status_code == 422

    # Login with wrong password / unknown user
    register_user(client, email="real@example.com", password="CorrectPassword123")
    wrong_pw = client.post(
        "/api/v1/auth/login",
        json={"email": "real@example.com", "password": "WrongPassword123"},
    )
    assert wrong_pw.status_code == 401

    unknown = client.post(
        "/api/v1/auth/login",
        json={"email": "nobody@example.com", "password": "CorrectPassword123"},
    )
    assert unknown.status_code == 401

    # Missing / malformed Bearer token
    assert client.get("/api/v1/auth/me").status_code == 401
    assert client.get("/api/v1/auth/me", headers=auth_headers("not-a-valid-jwt")).status_code == 401
    assert client.get("/api/v1/membership").status_code == 401
    assert client.get("/api/v1/checkins").status_code == 401
    assert client.get("/api/v1/analytics/summary").status_code == 401


def test_strict_per_user_isolation(client: TestClient) -> None:
    user_a = register_user(client, email="alice@example.com", display_name="Alice")
    user_b = register_user(client, email="bob@example.com", display_name="Bob")

    headers_a = auth_headers(user_a["access_token"])
    headers_b = auth_headers(user_b["access_token"])

    # Alice creates a check-in and customizes her membership
    checkin_res = client.post(
        "/api/v1/checkins",
        headers=headers_a,
        json={"venue_type": "gym", "category": "weight_training", "note": "Alice secret leg day"},
    )
    assert checkin_res.status_code == 201
    alice_checkin_id = checkin_res.json()["id"]

    # Bob sees zero check-ins and cannot edit or delete Alice's check-in
    bob_list = client.get("/api/v1/checkins", headers=headers_b)
    assert bob_list.status_code == 200
    assert bob_list.json() == []

    bob_patch = client.patch(
        f"/api/v1/checkins/{alice_checkin_id}",
        headers=headers_b,
        json={"note": "Hacked"},
    )
    assert bob_patch.status_code == 404

    bob_delete = client.delete(
        f"/api/v1/checkins/{alice_checkin_id}",
        headers=headers_b,
    )
    assert bob_delete.status_code == 404

    # Bob's analytics and exports must not include Alice's check-in
    bob_analytics = client.get("/api/v1/analytics/summary", headers=headers_b).json()
    assert bob_analytics["overall_stats"]["total_workouts"] == 0

    bob_backup = client.get("/api/v1/export/json", headers=headers_b).json()
    assert bob_backup["checkins"] == []


def test_production_requires_strong_jwt_secret() -> None:
    for env in ("production", "prod", "staging", "PROD", "Staging"):
        prod_settings = Settings(ENVIRONMENT=env, JWT_SECRET_KEY="short")
        with pytest.raises(ValueError, match="JWT_SECRET_KEY"):
            _ = prod_settings.resolved_jwt_secret

        missing_settings = Settings(ENVIRONMENT=env, JWT_SECRET_KEY=None)
        with pytest.raises(ValueError, match="JWT_SECRET_KEY"):
            _ = missing_settings.resolved_jwt_secret

    # Explicit custom short secret is rejected in ANY environment
    dev_short = Settings(ENVIRONMENT="development", JWT_SECRET_KEY="too-short-secret")
    with pytest.raises(ValueError, match="32 characters"):
        _ = dev_short.resolved_jwt_secret

    test_short = Settings(ENVIRONMENT="test", JWT_SECRET_KEY="1234567890")
    with pytest.raises(ValueError, match="32 characters"):
        _ = test_short.resolved_jwt_secret


def test_jwt_algorithm_strict_whitelist() -> None:
    for allowed in ("HS256", "HS384", "HS512"):
        s = Settings(JWT_ALGORITHM=allowed)
        assert s.JWT_ALGORITHM == allowed

    for forbidden in ("none", "RS256", "ES256", "HS128"):
        with pytest.raises(ValidationError):
            Settings(JWT_ALGORITHM=forbidden)  # type: ignore[arg-type]


def test_cors_wildcard_rejected_in_production_environments() -> None:
    for env in ("production", "prod", "staging"):
        s = Settings(ENVIRONMENT=env, CORS_ORIGINS="*")
        with pytest.raises(ValueError, match="Wildcard"):
            _ = s.cors_origin_list

        s_mixed = Settings(ENVIRONMENT=env, CORS_ORIGINS="https://app.example.com, *")
        with pytest.raises(ValueError, match="Wildcard"):
            _ = s_mixed.cors_origin_list

    valid_prod = Settings(ENVIRONMENT="production", CORS_ORIGINS="https://app.example.com")
    assert valid_prod.cors_origin_list == ["https://app.example.com"]


def test_eager_startup_secret_validation_and_prod_docs_disabled(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_url = f"sqlite:///{tmp_path / 'startup_test.db'}"
    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setenv("ENVIRONMENT", "staging")
    monkeypatch.setenv("JWT_SECRET_KEY", "short-bad-secret")
    monkeypatch.setenv("CORS_ORIGINS", "https://staging.example.com")
    get_settings.cache_clear()

    test_engine = create_db_engine(db_url)
    try:
        app = create_app(db_engine=test_engine)
        with pytest.raises(ValueError, match="JWT_SECRET_KEY"):
            with TestClient(app):
                pass

        # With valid strong secret in production, startup succeeds and /docs + /redoc are disabled
        monkeypatch.setenv("ENVIRONMENT", "production")
        monkeypatch.setenv(
            "JWT_SECRET_KEY",
            "production-super-strong-signing-secret-with-at-least-32-chars",
        )
        monkeypatch.setenv("CORS_ORIGINS", "https://mygym.example.com")
        get_settings.cache_clear()

        prod_app = create_app(db_engine=test_engine)

        from sqlalchemy.orm import sessionmaker

        ProdSession = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)

        def _override_prod_db():
            db = ProdSession()
            try:
                yield db
            finally:
                db.close()

        prod_app.dependency_overrides[get_db] = _override_prod_db
        with TestClient(prod_app) as prod_client:
            assert prod_client.get("/api/v1/health").status_code == 200
            assert prod_client.get("/docs").status_code == 404
            assert prod_client.get("/redoc").status_code == 404
    finally:
        test_engine.dispose()
        get_settings.cache_clear()


def test_security_headers_and_cors_hardening(client: TestClient) -> None:
    api_res = client.get("/api/v1/health")
    assert api_res.status_code == 200
    assert api_res.headers["x-content-type-options"] == "nosniff"
    assert api_res.headers["x-frame-options"] == "DENY"
    assert api_res.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert api_res.headers["cache-control"] == "no-store"
    assert api_res.headers["content-security-policy"] == CONTENT_SECURITY_POLICY

    # Swagger /docs skips CSP in non-prod so Swagger UI assets load cleanly
    docs_res = client.get("/docs")
    assert docs_res.status_code == 200
    assert "content-security-policy" not in docs_res.headers
    assert docs_res.headers["x-content-type-options"] == "nosniff"
    assert docs_res.headers["x-frame-options"] == "DENY"

    # CORS preflight verifies allow_credentials=False and explicit allowlists
    preflight = client.options(
        "/api/v1/health",
        headers={
            "Origin": "http://localhost:8000",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == "http://localhost:8000"
    assert preflight.headers.get("access-control-allow-credentials") is None


def test_scrypt_upgraded_n_and_legacy_hash_compatibility() -> None:
    assert SCRYPT_N == 32768
    new_hash = hash_password("MyPass123!")
    assert new_hash.startswith("scrypt$32768$8$1$")
    assert verify_password("MyPass123!", new_hash) is True
    assert verify_password("WrongPass!", new_hash) is False

    # Dummy hash uses upgraded scrypt params
    assert DUMMY_PASSWORD_HASH.startswith("scrypt$32768$8$1$")

    # Legacy n=16384 hash continues to verify cleanly
    salt = b"0123456789abcdef"
    legacy_dk = hashlib.scrypt(
        b"LegacyPass123!",
        salt=salt,
        n=16384,
        r=8,
        p=1,
        maxmem=32 * 1024 * 1024,
        dklen=32,
    )
    legacy_hash = f"scrypt$16384$8$1${salt.hex()}${legacy_dk.hex()}"
    assert verify_password("LegacyPass123!", legacy_hash) is True
    assert verify_password("WrongPass!", legacy_hash) is False


def test_database_url_normalization() -> None:
    from app.database import normalize_database_url

    assert normalize_database_url("sqlite:///./test.db") == "sqlite:///./test.db"
    assert (
        normalize_database_url("postgres://user:pw@localhost:5432/mygym")
        == "postgresql+psycopg://user:pw@localhost:5432/mygym"
    )
    assert (
        normalize_database_url("postgresql://user:pw@localhost:5432/mygym")
        == "postgresql+psycopg://user:pw@localhost:5432/mygym"
    )
    assert (
        normalize_database_url("postgresql+psycopg://user:pw@localhost:5432/mygym")
        == "postgresql+psycopg://user:pw@localhost:5432/mygym"
    )
    # Strips pgbouncer=true while preserving sslmode=require and other libpq params
    assert (
        normalize_database_url(
            "postgres://postgres.proj:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
            "?pgbouncer=true&sslmode=require"
        )
        == "postgresql+psycopg://postgres.proj:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
        "?sslmode=require"
    )
    assert (
        normalize_database_url(
            "postgresql://user:pw@db.example.com:6543/mygym?PGBOUNCER=true"
        )
        == "postgresql+psycopg://user:pw@db.example.com:6543/mygym"
    )
    assert (
        normalize_database_url(
            "postgresql://user:pw@db.example.com:5432/mygym?sslmode=require&pgbouncer=true&connect_timeout=10"
        )
        == "postgresql+psycopg://user:pw@db.example.com:5432/mygym?sslmode=require&connect_timeout=10"
    )


def test_supabase_pooler_detection_and_engine_kwargs(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import database as db_mod

    # Detection helper
    assert db_mod.is_supabase_transaction_pooler(
        "postgresql://postgres.ref:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
    ) is True
    assert db_mod.is_supabase_transaction_pooler(
        "postgresql://postgres.ref:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"
    ) is True
    assert db_mod.is_supabase_transaction_pooler(
        "postgresql://user:pw@pgbouncer.internal:6543/mygym"
    ) is True
    assert db_mod.is_supabase_transaction_pooler(
        "postgresql://user:pw@pgbouncer.internal:5432/mygym?pgbouncer=true&sslmode=require"
    ) is True
    assert db_mod.is_supabase_transaction_pooler(
        "postgresql://user:pw@db.example.com:5432/mygym?sslmode=require"
    ) is False
    assert db_mod.is_supabase_transaction_pooler("sqlite:///./test.db") is False

    # SQLite engine kwargs
    assert db_mod.build_engine_kwargs("sqlite:///./test.db") == {
        "future": True,
        "connect_args": {"check_same_thread": False},
    }

    # Standard PostgreSQL engine kwargs (no prepare_threshold override)
    assert db_mod.build_engine_kwargs(
        "postgresql://user:pw@db.example.com:5432/mygym?sslmode=require"
    ) == {
        "future": True,
        "pool_pre_ping": True,
        "pool_recycle": 300,
    }

    # Verify create_db_engine strips pgbouncer=true from URL while STILL disabling prepared statements
    captured: dict[str, object] = {}

    def _fake_create_engine(url: str, **kwargs: object) -> object:
        captured["url"] = url
        captured["kwargs"] = kwargs
        return object()

    monkeypatch.setattr(db_mod, "create_engine", _fake_create_engine)

    db_mod.create_db_engine(
        "postgres://postgres.ref:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
        "?pgbouncer=true&sslmode=require"
    )
    assert captured["url"] == (
        "postgresql+psycopg://postgres.ref:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
        "?sslmode=require"
    )
    assert captured["kwargs"] == {
        "future": True,
        "pool_pre_ping": True,
        "pool_recycle": 300,
        "connect_args": {"prepare_threshold": None},
    }

    # Custom host with port 5432 + ?pgbouncer=true must STILL set prepare_threshold=None
    captured.clear()
    db_mod.create_db_engine(
        "postgresql://user:pw@pgbouncer.internal:5432/mygym?pgbouncer=true&sslmode=require"
    )
    assert captured["url"] == (
        "postgresql+psycopg://user:pw@pgbouncer.internal:5432/mygym?sslmode=require"
    )
    assert captured["kwargs"] == {
        "future": True,
        "pool_pre_ping": True,
        "pool_recycle": 300,
        "connect_args": {"prepare_threshold": None},
    }

