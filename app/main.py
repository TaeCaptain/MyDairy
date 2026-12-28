"""FastAPI application entrypoint for MyGym Diary."""

from __future__ import annotations

import math
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from sqlalchemy import Engine

from app.config import get_settings
from app.database import engine, init_db
from app.routers import (
    analytics,
    auth,
    calendar,
    checkins,
    export,
    health,
    membership,
    memberships,
    plans,
)

CONTENT_SECURITY_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' data: blob: https://*.basemaps.cartocdn.com https://tile.openstreetmap.org https://*.tile.openstreetmap.org; "
    "connect-src 'self' https://nominatim.openstreetmap.org; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)
_DOCS_PATHS = frozenset({"/docs", "/redoc", "/openapi.json"})


def _sanitize_validation_value(value: Any) -> Any:
    """Convert non-finite floats (NaN/Inf) in validation errors so JSON serialization never 500s."""
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _sanitize_validation_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_validation_value(item) for item in value]
    return value


def create_app(db_engine: Engine | None = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""
    settings = get_settings()
    target_engine = db_engine or engine
    is_prod = settings.is_production

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        """Validate security config eagerly and initialize database schema on startup."""
        _ = settings.resolved_jwt_secret
        _ = settings.cors_origin_list
        init_db(target_engine)
        yield

    application = FastAPI(
        title=settings.APP_NAME,
        version="2.2.0",
        description="Dual-venue multi-membership gym ROI, scheduled workout plans & consistency tracker API",
        docs_url=None if is_prod else "/docs",
        redoc_url=None if is_prod else "/redoc",
        openapi_url=None if is_prod else "/openapi.json",
        lifespan=lifespan,
    )

    @application.exception_handler(RequestValidationError)
    async def handle_request_validation_error(
        _request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        safe_errors = _sanitize_validation_value(jsonable_encoder(exc.errors()))
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={"detail": safe_errors},
        )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @application.middleware("http")
    async def add_security_headers(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        path = request.url.path
        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        if path not in _DOCS_PATHS:
            response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        return response

    # Mount all /api/v1/* routers first so API routes always take precedence over static assets.
    application.include_router(health.router)
    application.include_router(auth.router)
    application.include_router(membership.router)
    application.include_router(memberships.router)
    application.include_router(checkins.router)
    application.include_router(plans.router)
    application.include_router(analytics.router)
    application.include_router(calendar.router)
    application.include_router(export.router)

    frontend_dir: Path = settings.frontend_dir

    @application.get("/", include_in_schema=False)
    def serve_index() -> FileResponse:
        index_path = frontend_dir / "index.html"
        if not index_path.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Frontend index.html not found.",
            )
        return FileResponse(index_path, media_type="text/html; charset=utf-8")

    @application.get("/manifest.webmanifest", include_in_schema=False)
    def serve_manifest() -> FileResponse:
        manifest_path = frontend_dir / "manifest.webmanifest"
        if not manifest_path.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="PWA manifest not found.",
            )
        return FileResponse(manifest_path, media_type="application/manifest+json")

    @application.get("/sw.js", include_in_schema=False)
    def serve_service_worker() -> FileResponse:
        sw_path = frontend_dir / "sw.js"
        if not sw_path.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Service worker not found.",
            )
        return FileResponse(sw_path, media_type="application/javascript; charset=utf-8")

    if frontend_dir.is_dir():
        application.mount(
            "/",
            StaticFiles(directory=str(frontend_dir), html=True),
            name="frontend",
        )

    return application


app = create_app()
