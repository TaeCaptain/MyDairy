"""Application settings loaded from environment variables."""

from __future__ import annotations

import logging
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)

PRODUCTION_ENVIRONMENTS: frozenset[str] = frozenset({"production", "prod", "staging"})
_EPHEMERAL_DEV_SECRET: str | None = None


def _get_ephemeral_dev_secret() -> str:
    global _EPHEMERAL_DEV_SECRET
    if _EPHEMERAL_DEV_SECRET is None:
        _EPHEMERAL_DEV_SECRET = secrets.token_urlsafe(48)
    return _EPHEMERAL_DEV_SECRET


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "MyGym Diary"
    ENVIRONMENT: str = "development"
    DATABASE_URL: str = "sqlite:///./mygym_diary.db"
    JWT_SECRET_KEY: str | None = None
    JWT_ALGORITHM: Literal["HS256", "HS384", "HS512"] = "HS256"
    JWT_EXPIRE_MINUTES: int = 60 * 24 * 30  # 30 days
    CORS_ORIGINS: str = (
        "http://localhost:8000,http://127.0.0.1:8000,"
        "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173"
    )

    @field_validator("ENVIRONMENT")
    @classmethod
    def normalize_environment(cls, value: str) -> str:
        return value.strip().lower()

    @property
    def is_production(self) -> bool:
        return self.ENVIRONMENT.lower() in PRODUCTION_ENVIRONMENTS

    @property
    def cors_origin_list(self) -> list[str]:
        origins = [item.strip() for item in self.CORS_ORIGINS.split(",") if item.strip()]
        origins = origins or ["http://localhost:8000"]
        if self.is_production and "*" in origins:
            raise ValueError(
                f"Wildcard '*' is not allowed in CORS_ORIGINS in {self.ENVIRONMENT} environment."
            )
        return origins

    @property
    def resolved_jwt_secret(self) -> str:
        secret = (self.JWT_SECRET_KEY or "").strip()
        if self.is_production:
            if len(secret) < 32 or secret.startswith("replace-with-"):
                raise ValueError(
                    "JWT_SECRET_KEY must be set to a strong secret (>= 32 chars) "
                    f"in {self.ENVIRONMENT} environment."
                )
            return secret

        if not secret or secret.startswith("replace-with-"):
            logger.warning(
                "JWT_SECRET_KEY is not configured; using an ephemeral dev signing key. "
                "Set JWT_SECRET_KEY in .env for persistent tokens across restarts."
            )
            return _get_ephemeral_dev_secret()

        if len(secret) < 32:
            raise ValueError(
                "JWT_SECRET_KEY must be at least 32 characters when explicitly configured."
            )
        return secret

    @property
    def frontend_dir(self) -> Path:
        repo_frontend = Path(__file__).resolve().parent.parent / "frontend"
        if repo_frontend.is_dir():
            return repo_frontend
        cwd_frontend = Path.cwd() / "frontend"
        if cwd_frontend.is_dir():
            return cwd_frontend
        return repo_frontend


@lru_cache
def get_settings() -> Settings:
    return Settings()
