"""FastAPI entry point: ``uvicorn app.main:app --reload --no-access-log``."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import FastAPI, Request, Response, status
from fastapi.responses import JSONResponse
from sqlmodel import Session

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
from app.config import Settings, get_settings
from app.db import make_engine, run_migrations
from app.errors import StintError, error_response
from app.mobile_app import create_mobile_app
from app.services.email.providers import PendingAuths
from app.services.email.tokens import KeyringTokenStore, TokenStore
from app.services.mobile import MobileServer
from app.services.tailoring_choice import TailoringChoice
from app.services.threads import run_to_end
from app.services.watcher import watch_forever

log = logging.getLogger("stint")

# What a browser on this computer sends as Host, with any port.
_LOCAL_HOST = re.compile(r"(localhost|127\.0\.0\.1|\[::1\])(:\d+)?", re.IGNORECASE)
# Pages a link on another site may lead to: where mail providers send you back after signing in,
# and the API docs that the README links to.
_LINKED_FROM_ELSEWHERE = frozenset({"/api/email/oauth/callback", "/docs"})


def _is_local_origin(origin: str) -> bool:
    try:
        parsed = urlparse(origin)
        host = parsed.hostname
    except ValueError:
        return False
    if parsed.scheme == "tauri":
        return host == "localhost"
    return parsed.scheme in ("http", "https") and host in (
        "localhost",
        "127.0.0.1",
        "::1",
        "tauri.localhost",
    )


async def _sync_mail_periodically(app: FastAPI, settings: Settings) -> None:
    """While an account is connected, sync in the background so the pipeline keeps itself
    up to date without anyone pressing a button."""

    def sync_once() -> None:
        with Session(app.state.engine) as session:
            email.run_sync(session, settings, app.state.token_store)

    while True:
        await asyncio.sleep(settings.email_sync_interval_min * 60)
        try:
            await run_to_end(sync_once)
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
        app.state.tailoring = TailoringChoice(settings, app.state.token_store)
        app.state.oauth_pending = PendingAuths()
        app.state.mobile = MobileServer(settings)
        app.state.mobile_app = create_mobile_app(
            app.state.engine, app.state.mobile.pairings, settings
        )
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
    async def _local_only(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # There is no sign-in: only this computer can connect. But a website can point its own
        # name at 127.0.0.1 (DNS rebinding), and the browser would then let it read the answers.
        # Host still carries that name.
        if not _LOCAL_HOST.fullmatch(request.headers.get("host", "")):
            return error_response(
                status.HTTP_403_FORBIDDEN,
                "forbidden_host",
                "The local Stint API only answers at localhost, 127.0.0.1 or [::1].",
            )
        # Block requests that arbitrary web pages make through the user's browser. Those that only
        # read are blocked too: some of them do work, such as asking GitHub or building a PDF.
        # A sandboxed frame on any page sends the origin "null". The web app's server sends none.
        origin = request.headers.get("origin")
        changes = request.method not in ("GET", "HEAD", "OPTIONS")
        cross_site = request.headers.get("sec-fetch-site", "").lower() == "cross-site"
        linked = request.method == "GET" and request.url.path in _LINKED_FROM_ELSEWHERE
        if (changes and origin and not _is_local_origin(origin)) or (cross_site and not linked):
            return error_response(
                status.HTTP_403_FORBIDDEN,
                "forbidden_origin",
                "Cross-origin requests to the local Stint API are blocked.",
            )
        return await call_next(request)

    @app.exception_handler(StintError)
    async def _explain(_: Request, exc: StintError) -> JSONResponse:
        return error_response(exc.status_code, exc.code, str(exc), exc.detail)

    for api in (
        system,
        master_resumes,
        versions,
        applications,
        tailor,
        email,
        brief,
        analytics,
        library,
        mobile,
    ):
        app.include_router(api.router)
    return app


app = create_app()
