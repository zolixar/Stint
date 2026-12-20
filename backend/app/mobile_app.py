"""The API phones use, served over HTTPS by ``app.services.mobile.MobileServer``.

A separate application rather than more routes on the main one, so a route added to the main
API can never become reachable from the network by accident.
"""

from __future__ import annotations

import hashlib
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Path, Response, status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import Engine
from sqlalchemy.orm.exc import StaleDataError
from sqlmodel import Session, select

from app.api.deps import SessionDep
from app.models import JobApplication, MobileDevice, utcnow
from app.schemas.api import ErrorBody
from app.schemas.mobile import (
    MobileApplication,
    MobileUpdate,
    PairRequest,
    PairResponse,
    SyncResponse,
)
from app.services.compiler import sha256_file
from app.services.mobile import Pairings, hash_secret
from app.services.mobile_sync import applications_for_phone, find_pdf
from app.services.pipeline import change_status

bearer = HTTPBearer(auto_error=False)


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


def _etag_matches(header_value: str | None, etag: str) -> bool:
    if not header_value:
        return False
    for part in header_value.split(","):
        token = part.strip()
        if token == "*":
            return True
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == etag:
            return True
    return False


@router.get("/sync", response_model=SyncResponse)
def sync(
    session: SessionDep,
    device: DeviceDep,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """Everything the phone keeps offline except the PDFs, which it fetches by hash. Answers
    304 when nothing has changed since the ETag it sends."""
    body = SyncResponse(applications=applications_for_phone(session)).model_dump_json().encode()
    etag = f'"{hashlib.sha256(body).hexdigest()}"'
    device.last_seen_at = utcnow()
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
    if _etag_matches(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(body, media_type="application/json", headers=headers)


@router.get("/pdfs/{sha256}", response_class=FileResponse)
def pdf(
    sha256: Annotated[str, Path(pattern=r"^[0-9a-f]{64}$")], session: SessionDep
) -> FileResponse:
    stored = find_pdf(session, sha256)
    if stored is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That exact PDF is no longer on this Mac.")
    try:
        if sha256_file(stored.path) != sha256:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, "That exact PDF is no longer on this Mac."
            )
    except OSError as exc:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "That exact PDF is no longer on this Mac."
        ) from exc
    return FileResponse(
        stored.path, media_type="application/pdf", headers={"Cache-Control": "no-store"}
    )


@router.patch(
    "/applications/{application_id}",
    response_model=MobileApplication,
    responses={409: {"model": ErrorBody}},
)
def update(
    application_id: int, body: MobileUpdate, session: SessionDep
) -> MobileApplication | JSONResponse:
    """Apply a change made on the phone. Sending the same change twice is harmless, so the
    phone can retry when it never saw the answer."""
    application = session.get(JobApplication, application_id)
    if application is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This application was deleted.")
    now = utcnow()
    changed = False
    if body.status is not None and body.status != application.status:
        if body.expected_status != application.status:
            conflict = ErrorBody(
                error="status_conflict",
                message=f"{application.company} was already moved to {application.status.value}.",
                detail={"current": application.status.value},
            )
            return JSONResponse(conflict.model_dump(), status_code=status.HTTP_409_CONFLICT)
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
        session.commit()
    rows = applications_for_phone(session, application_id)
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This application was deleted.")
    return rows[0]


@router.delete("/device", status_code=status.HTTP_204_NO_CONTENT)
def unpair(session: SessionDep, device: DeviceDep) -> Response:
    session.delete(device)
    try:
        session.commit()
    except StaleDataError:
        session.rollback()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def create_mobile_app(engine: Engine, pairings: Pairings) -> FastAPI:
    app = FastAPI(title="Stint phone API", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine = engine

    @app.post("/mobile/v1/pair", response_model=PairResponse)
    def pair(body: PairRequest) -> PairResponse:
        """The only request without a token: trades a one-time code for one."""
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
