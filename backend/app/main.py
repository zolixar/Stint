"""FastAPI entry point: ``uvicorn app.main:app --reload --no-access-log``."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import FastAPI, Request, Response, status
from fastapi.responses import JSONResponse

from app.api import (
    analytics,
    applications,
    brief,
    email,
    library,
    master_resumes,
    mobile,
    system,
    tailor,
    versions,
)
from app.api.versions import TailoringRejected
from app.config import Settings, get_settings
from app.db import make_engine, run_migrations
from app.mobile_app import create_mobile_app
from app.schemas.api import ErrorBody
from app.services.compiler import CompileError
from app.services.email.tokens import KeyringTokenStore, TokenStore
from app.services.llm import ProviderError, ProviderUnavailable
from app.services.mobile import MobileServer
from app.services.toolchain import ToolMissingError
from app.services.watcher import watch_forever

log = logging.getLogger("stint")


async def _sync_mail_periodically(app: FastAPI, settings: Settings) -> None:
    """While an account is connected, sync in the background so the pipeline keeps itself
    up to date without anyone pressing a button."""
    from sqlmodel import Session
    from starlette.concurrency import run_in_threadpool

    while True:
        await asyncio.sleep(settings.email_sync_interval_min * 60)
        store: TokenStore = app.state.token_store
        if not await run_in_threadpool(email.connected_providers, store):
            continue

        def once(store: TokenStore = store) -> None:
            with Session(app.state.engine) as session:
                email.run_sync(session, settings, store, days=7)

        try:
            await run_in_threadpool(once)
        except Exception:  # keep the loop alive; the next run retries
            log.exception("background mail sync failed")


def create_app(settings: Settings | None = None, token_store: TokenStore | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        settings.ensure_dirs()
        url = settings.resolved_database_url
        run_migrations(url)
        app.state.settings = settings
        app.state.engine = make_engine(url)
        app.state.token_store = token_store or KeyringTokenStore()
        app.state.oauth_pending = {}
        app.state.mobile = MobileServer(settings)
        app.state.mobile_app = create_mobile_app(app.state.engine, app.state.mobile.pairings)
        if app.state.mobile.enabled:
            await app.state.mobile.start(app.state.mobile_app)
        task = (
            asyncio.create_task(_sync_mail_periodically(app, settings))
            if settings.email_sync_interval_min > 0
            else None
        )
        stop_watching = asyncio.Event()
        app.state.watch_task = (
            asyncio.create_task(watch_forever(app.state.engine, settings, stop_watching))
            if settings.watch_enabled
            else None
        )
        yield
        await app.state.mobile.stop()
        stop_watching.set()
        for running in (task, app.state.watch_task):
            if running:
                running.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await running
        app.state.engine.dispose()

    app = FastAPI(
        title="Stint core engine",
        version="0.1.0",
        description="Local-first resume compiler, ATS stress-tester and application tracker.",
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def _local_origin_guard(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # Block cross-site state-changing requests from arbitrary web pages in the user's browser.
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            origin = request.headers.get("origin")
            if origin and origin != "null":
                parsed = urlparse(origin)
                allowed_hosts = {"localhost", "127.0.0.1", "::1", "tauri.localhost"}
                if parsed.hostname not in allowed_hosts and parsed.scheme != "tauri":
                    return JSONResponse(
                        ErrorBody(
                            error="forbidden_origin",
                            message="Cross-origin requests to the local Stint API are blocked.",
                        ).model_dump(),
                        status_code=status.HTTP_403_FORBIDDEN,
                    )
        return await call_next(request)

    @app.exception_handler(ToolMissingError)
    async def _tool_missing(_: Request, exc: ToolMissingError) -> JSONResponse:
        body = ErrorBody(
            error="tool_missing",
            message=str(exc),
            detail={"tool": exc.tool, "install_hint": exc.install_hint},
        )
        return JSONResponse(body.model_dump(), status_code=status.HTTP_424_FAILED_DEPENDENCY)

    @app.exception_handler(CompileError)
    async def _compile_failed(_: Request, exc: CompileError) -> JSONResponse:
        body = ErrorBody(
            error="compile_failed",
            message="Typst could not compile this resume.",
            detail={"diagnostics": exc.diagnostics},
        )
        return JSONResponse(body.model_dump(), status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)

    @app.exception_handler(TailoringRejected)
    async def _tailoring_rejected(_: Request, exc: TailoringRejected) -> JSONResponse:
        body = ErrorBody(
            error="tailoring_rejected",
            message="The tailored resume adds or rewrites content the master does not contain.",
            detail={"violations": [v.model_dump() for v in exc.preview.violations]},
        )
        return JSONResponse(body.model_dump(), status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)

    @app.exception_handler(ProviderUnavailable)
    async def _provider_unavailable(_: Request, exc: ProviderUnavailable) -> JSONResponse:
        body = ErrorBody(
            error="provider_unavailable",
            message=str(exc),
            detail={"provider": exc.provider, "hint": exc.hint},
        )
        return JSONResponse(body.model_dump(), status_code=status.HTTP_424_FAILED_DEPENDENCY)

    @app.exception_handler(ProviderError)
    async def _provider_error(_: Request, exc: ProviderError) -> JSONResponse:
        body = ErrorBody(error="provider_error", message=str(exc))
        return JSONResponse(body.model_dump(), status_code=status.HTTP_502_BAD_GATEWAY)

    app.include_router(system.router)
    app.include_router(master_resumes.router)
    app.include_router(versions.router)
    app.include_router(applications.router)
    app.include_router(tailor.router)
    app.include_router(email.router)
    app.include_router(brief.router)
    app.include_router(analytics.router)
    app.include_router(library.router)
    app.include_router(mobile.router)
    return app


app = create_app()
