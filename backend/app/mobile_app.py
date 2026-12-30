"""The API phones use, served over HTTPS by ``app.services.mobile.MobileServer``.

A separate application rather than more routes on the main one, so a route added to the main
API can never become reachable from the network by accident.
"""

from __future__ import annotations

import hashlib
import ipaddress
import re
import secrets
import threading
import time
from collections import deque
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Path, Response, status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError
from sqlmodel import Session, select
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.deps import SessionDep, SettingsDep, etag_matches
from app.config import Settings
from app.db import begin_write
from app.errors import error_response
from app.models import JobApplication, MobileDevice, utcnow
from app.schemas.api import ErrorBody
from app.schemas.mobile import (
    MobileApplication,
    MobileUpdate,
    PairRequest,
    PairResponse,
    SyncResponse,
)
from app.services.mobile import Pairings, hash_secret
from app.services.mobile_sync import applications_for_phone, find_pdf
from app.services.pipeline import change_status

bearer = HTTPBearer(auto_error=False)

MAX_BODY_BYTES = 64 * 1024
PAIR_ATTEMPTS = 10
PAIR_WINDOW_S = 60.0
LAST_SEEN_EVERY = timedelta(seconds=60)
"""Often enough for "last synced", without a write for every request."""


_BRACKET_HOST = re.compile(r"^\[([0-9a-fA-F:]+)\](?::\d+)?$")


class _BodyTooLarge(HTTPException):
    def __init__(self, message: str) -> None:
        super().__init__(status.HTTP_413_CONTENT_TOO_LARGE, message)


class PhoneOnly:
    """Turns away what the Stint app on a phone never sends, before anything reads it.

    The app sends no ``Origin``, a browser on the same Wi-Fi does. The app also asks for this
    computer by the address in the QR code, so any other name means a website is pointing its
    own name here."""

    def __init__(self, app: ASGIApp, bind_host: str) -> None:
        self.app = app
        self.bind_host = bind_host.lower()

    def _knows(self, host: str) -> bool:
        if not host:
            return False
        if host.startswith("["):
            match = _BRACKET_HOST.fullmatch(host)
            if not match:
                return False
            name = match.group(1)
        elif host.count(":") == 1:
            name, port = host.rsplit(":", 1)
            if not port.isdecimal():
                return False
        elif ":" in host:
            return False
        else:
            name = host
        name = name.lower().rstrip(".")
        if not name:
            return False
        if (
            name == "localhost"
            or (name.endswith(".local") and len(name) > len(".local"))
            or name == self.bind_host
        ):
            return True
        try:
            ipaddress.ip_address(name)
        except ValueError:
            return False
        return True

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)

        if "origin" in headers or not self._knows(headers.get("host", "")):
            refusal = error_response(
                status.HTTP_403_FORBIDDEN, "forbidden_origin", "Only the Stint app can connect."
            )
            await refusal(scope, receive, send)
            return
        too_large = "This request is too large."
        declared = headers.get("content-length", "")
        if declared.isdecimal() and int(declared) > MAX_BODY_BYTES:
            refusal = error_response(status.HTTP_413_CONTENT_TOO_LARGE, "too_large", too_large)
            await refusal(scope, receive, send)
            return

        size = 0

        async def limited() -> Message:
            nonlocal size
            message = await receive()
            size += len(message.get("body", b""))
            if size > MAX_BODY_BYTES:  # sent in pieces, without saying how much it would be
                raise _BodyTooLarge(too_large)
            return message

        await self.app(scope, limited, send)


class _Rate:
    """At most so many calls in a sliding window, whoever makes them."""

    def __init__(self, limit: int, window_s: float) -> None:
        self._limit = limit
        self._window = window_s
        self._calls: deque[float] = deque()
        self._lock = threading.Lock()

    def allows(self) -> bool:
        now = time.monotonic()
        with self._lock:
            while self._calls and now - self._calls[0] >= self._window:
                self._calls.popleft()
            if len(self._calls) >= self._limit:
                return False
            self._calls.append(now)
            return True


def current_device(
    session: SessionDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> MobileDevice:
    device = (
        session.exec(
            select(MobileDevice).where(
                MobileDevice.token_sha256 == hash_secret(credentials.credentials)
            )
        ).first()
        if credentials
        else None
    )
    if device is None:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "This phone isn't paired with Stint.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return device


DeviceDep = Annotated[MobileDevice, Depends(current_device)]

router = APIRouter(prefix="/mobile/v1", dependencies=[Depends(current_device)])


@router.get("/sync", response_model=SyncResponse)
def sync(
    session: SessionDep,
    settings: SettingsDep,
    device: DeviceDep,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """Everything the phone keeps offline except the PDFs, which it fetches by hash. Answers
    304 when nothing has changed since the ETag it sends."""
    rows = applications_for_phone(session, settings)
    body = SyncResponse(applications=rows).model_dump_json().encode()
    etag = f'"{hashlib.sha256(body).hexdigest()}"'
    now = utcnow()
    if device.last_seen_at is None or now - device.last_seen_at >= LAST_SEEN_EVERY:
        device.last_seen_at = now
        session.add(device)
        try:
            session.commit()
        except StaleDataError as exc:
            session.rollback()
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED,
                "This phone isn't paired with Stint.",
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc
    headers = {"ETag": etag, "Cache-Control": "no-store"}
    if etag_matches(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(body, media_type="application/json", headers=headers)


@router.get("/pdfs/{sha256}", response_class=FileResponse)
def pdf(
    sha256: Annotated[str, Path(pattern=r"^[0-9a-f]{64}$")],
    session: SessionDep,
    settings: SettingsDep,
) -> FileResponse:
    path = find_pdf(session, settings, sha256)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That exact PDF is no longer on this Mac.")
    return FileResponse(path, media_type="application/pdf", headers={"Cache-Control": "no-store"})


@router.patch(
    "/applications/{application_id}",
    response_model=MobileApplication,
    responses={409: {"model": ErrorBody}},
)
def update(
    application_id: int, body: MobileUpdate, session: SessionDep, settings: SettingsDep
) -> MobileApplication | JSONResponse:
    """Apply a change made on the phone. Sending the same change twice is harmless, so the
    phone can retry when it never saw the answer."""
    gone = HTTPException(status.HTTP_404_NOT_FOUND, "This application was deleted.")
    # The status is compared and set under one lock, so a change made here in between counts.
    begin_write(session)
    application = session.get(JobApplication, application_id)
    if application is None:
        raise gone
    now = utcnow()
    changed = False
    if body.status is not None and body.status != application.status:
        if body.expected_status != application.status:
            return error_response(
                status.HTTP_409_CONFLICT,
                "status_conflict",
                f"{application.company} was already moved to {application.status.value}.",
                {"current": application.status.value},
            )
        # A phone clock running ahead mustn't put a change in the future.
        change_status(session, application, body.status, min(body.changed_at, now))
        changed = True
    # Last write wins for the reminder: a wrong date costs little and is easy to fix.
    if (
        "next_follow_up_at" in body.model_fields_set
        and body.next_follow_up_at != application.next_follow_up_at
    ):
        application.next_follow_up_at = body.next_follow_up_at
        changed = True
    if changed:
        application.updated_at = now
        session.add(application)
        try:
            session.commit()
        except (StaleDataError, IntegrityError) as exc:
            session.rollback()
            raise gone from exc
    else:
        session.rollback()  # nothing to write: let go of the lock
    rows = applications_for_phone(session, settings, application_id)
    if not rows:
        raise gone
    return rows[0]


@router.delete("/device", status_code=status.HTTP_204_NO_CONTENT)
def unpair(session: SessionDep, device: DeviceDep) -> Response:
    session.delete(device)
    try:
        session.commit()
    except StaleDataError:
        session.rollback()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def create_mobile_app(engine: Engine, pairings: Pairings, settings: Settings) -> FastAPI:
    app = FastAPI(title="Stint phone API", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine = engine
    app.state.settings = settings
    app.add_middleware(PhoneOnly, bind_host=settings.mobile_host)

    @app.exception_handler(_BodyTooLarge)
    async def _too_large(_: object, exc: _BodyTooLarge) -> JSONResponse:
        return error_response(status.HTTP_413_CONTENT_TOO_LARGE, "too_large", str(exc.detail))

    pair_rate = _Rate(PAIR_ATTEMPTS, PAIR_WINDOW_S)

    @app.post("/mobile/v1/pair", response_model=PairResponse)
    def pair(body: PairRequest) -> PairResponse:
        """The only request without a token: trades a one-time code for one."""
        if not pair_rate.allows():
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "Too many tries. Wait a minute, then show a new code on your Mac.",
                headers={"Retry-After": str(int(PAIR_WINDOW_S))},
            )
        if not pairings.redeem(body.code):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "This pairing code has expired or was already used. Show a new one on your Mac.",
            )
        token = secrets.token_urlsafe(32)
        with Session(engine) as session:
            device = MobileDevice(name=body.device_name.strip(), token_sha256=hash_secret(token))
            session.add(device)
            session.commit()
            session.refresh(device)
            assert device.id is not None
            return PairResponse(token=token, device_id=device.id)

    app.include_router(router)
    return app
