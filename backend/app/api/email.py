"""Read-only mail sync: connect accounts, sync, and review what was matched."""

from __future__ import annotations

import html
import threading
import time
from datetime import UTC, datetime
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, col, select

from app.api.applications import TransportDep
from app.api.deps import SessionDep, SettingsDep
from app.config import Settings
from app.models import ApplicationStatus, EmailEvent, EmailProvider, JobApplication
from app.services.email.providers import (
    OAUTH_TTL_S,
    SPECS,
    MailError,
    NotConfigured,
    PendingAuth,
    ProviderName,
    authorize_url,
    client_credentials,
    default_since,
    exchange_code,
    mailbox,
)
from app.services.email.sync import SyncReport, apply_event, apply_messages
from app.services.email.tokens import TokenStore, TokenStoreError

router = APIRouter(tags=["email"])
_PROVIDER_LOCKS: dict[str, threading.Lock] = {name: threading.Lock() for name in SPECS}


def get_store(request: Request) -> TokenStore:
    store: TokenStore = request.app.state.token_store
    return store


def get_pending(request: Request) -> dict[str, PendingAuth]:
    pending: dict[str, PendingAuth] = request.app.state.oauth_pending
    return pending


StoreDep = Annotated[TokenStore, Depends(get_store)]
PendingDep = Annotated[dict[str, PendingAuth], Depends(get_pending)]


class AccountRead(BaseModel):
    provider: ProviderName
    configured: bool
    connected: bool
    account: str | None
    last_sync_at: datetime | None
    setup_hint: str


class ConnectResponse(BaseModel):
    authorize_url: str


class SyncRequest(BaseModel):
    days: int = Field(default=30, ge=1, le=365)
    provider: ProviderName | None = None


class ChangeRead(BaseModel):
    application_id: int
    company: str
    from_status: str
    to_status: str
    subject: str
    received_at: datetime


class SyncReportRead(BaseModel):
    provider: str
    scanned: int
    relevant: int
    already_seen: int
    changes: list[ChangeRead]
    unmatched: int
    error: str | None = None


class EmailEventRead(BaseModel):
    id: int
    job_application_id: int | None
    provider: str
    sender: str
    subject: str
    detected_status: str | None
    received_at: datetime
    classification_reason: str | None
    match_reason: str | None


class AssignRequest(BaseModel):
    job_application_id: int


def _event_read(e: EmailEvent) -> EmailEventRead:
    assert e.id is not None
    return EmailEventRead(
        id=e.id,
        job_application_id=e.job_application_id,
        provider=e.provider.value,
        sender=e.sender,
        subject=e.subject,
        detected_status=e.detected_status,
        received_at=e.received_at,
        classification_reason=e.classification_reason,
        match_reason=e.match_reason,
    )


@router.get("/api/email/accounts", response_model=list[AccountRead])
def accounts(settings: SettingsDep, store: StoreDep) -> list[AccountRead]:
    out: list[AccountRead] = []
    for name, spec in SPECS.items():
        try:
            client_credentials(name, settings)
            configured = True
        except NotConfigured:
            configured = False
        record = store.load(name)
        last = record.get("last_sync_at") if record else None
        out.append(
            AccountRead(
                provider=name,
                configured=configured,
                connected=record is not None,
                account=record.get("account") if record else None,
                last_sync_at=datetime.fromisoformat(last) if last else None,
                setup_hint=spec.setup_hint,
            )
        )
    return out


@router.post("/api/email/{provider}/connect", response_model=ConnectResponse)
def connect(
    provider: ProviderName, request: Request, settings: SettingsDep, pending: PendingDep
) -> ConnectResponse:
    """Start sign-in. Open the returned URL in a browser; the provider redirects back here."""
    host = "127.0.0.1" if provider == "gmail" else "localhost"  # each provider's loopback rule
    redirect_uri = f"http://{host}:{request.url.port or 80}/api/email/oauth/callback"
    try:
        return ConnectResponse(
            authorize_url=authorize_url(provider, settings, redirect_uri, pending)
        )
    except NotConfigured as exc:
        raise HTTPException(status.HTTP_424_FAILED_DEPENDENCY, str(exc)) from exc


def _page(title: str, message: str) -> HTMLResponse:
    body = (
        "<!doctype html><meta charset=utf-8><title>Stint</title>"
        "<body style='font:16px system-ui;max-width:32rem;margin:15vh auto;color:#1d2327'>"
        f"<h1 style='font-size:1.4rem'>{html.escape(title)}</h1><p>{html.escape(message)}</p>"
    )
    return HTMLResponse(
        body, headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"}
    )


@router.get("/api/email/oauth/callback", response_class=HTMLResponse, include_in_schema=False)
def oauth_callback(
    settings: SettingsDep,
    store: StoreDep,
    pending: PendingDep,
    transport: TransportDep,
    state: str = "",
    code: str | None = None,
    error: str | None = None,
) -> HTMLResponse:
    attempt = pending.pop(state, None)
    if attempt is None or time.monotonic() - attempt.created > OAUTH_TTL_S:
        return _page("Sign-in expired", "Start connecting again from Stint.")
    if error or not code:
        return _page("Not connected", f"The provider reported: {error or 'no code'}.")
    try:
        record = exchange_code(attempt, code, settings, store, transport)
    except MailError as exc:
        return _page("Not connected", str(exc))
    return _page(
        "Connected",
        f"Stint can now read {record['account']} (read-only). You can close this tab.",
    )


@router.post("/api/email/{provider}/disconnect", status_code=204)
def disconnect(provider: ProviderName, store: StoreDep) -> None:
    with _PROVIDER_LOCKS[provider]:
        store.delete(provider)


def run_sync(
    session: Session,
    settings: Settings,
    store: TokenStore,
    days: int,
    only: ProviderName | None = None,
    transport: httpx.BaseTransport | None = None,
) -> list[SyncReport | tuple[str, str]]:
    results: list[SyncReport | tuple[str, str]] = []
    for name in SPECS:
        if only and name != only:
            continue
        with _PROVIDER_LOCKS[name]:
            record = store.load(name)
            if record is None:
                continue
            try:
                box = mailbox(name, settings, store, transport, record=record)
                started = datetime.now(UTC)
                provider_enum = EmailProvider(name)
                seen = set(
                    session.exec(
                        select(EmailEvent.provider_message_id).where(
                            EmailEvent.provider == provider_enum
                        )
                    ).all()
                )
                fetched = list(box.messages(default_since(days), skip_ids=seen))
                report = apply_messages(session, provider_enum, fetched, pre_skipped=box.skipped)
                # Only persist updated tokens/timestamp if the account is still connected.
                if store.load(name) is not None:
                    record = box.record
                    record["last_sync_at"] = started.isoformat()
                    store.save(name, record)
                results.append(report)
            except (MailError, NotConfigured, TokenStoreError) as exc:
                results.append((name, str(exc)))
    return results


@router.post("/api/email/sync", response_model=list[SyncReportRead])
def sync(
    body: SyncRequest,
    session: SessionDep,
    settings: SettingsDep,
    store: StoreDep,
    transport: TransportDep,
) -> list[SyncReportRead]:
    """Read recent mail from every connected account and update matching applications."""
    out: list[SyncReportRead] = []
    for result in run_sync(session, settings, store, body.days, body.provider, transport):
        if isinstance(result, tuple):
            out.append(
                SyncReportRead(
                    provider=result[0],
                    scanned=0,
                    relevant=0,
                    already_seen=0,
                    changes=[],
                    unmatched=0,
                    error=result[1],
                )
            )
        else:
            out.append(
                SyncReportRead(
                    provider=result.provider,
                    scanned=result.scanned,
                    relevant=result.relevant,
                    already_seen=result.already_seen,
                    changes=[ChangeRead(**vars(c)) for c in result.changes],
                    unmatched=len(result.unmatched),
                )
            )
    return out


@router.get("/api/email/events", response_model=list[EmailEventRead])
def events(
    session: SessionDep,
    unmatched: bool = False,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[EmailEventRead]:
    query = select(EmailEvent).order_by(col(EmailEvent.received_at).desc()).limit(limit)
    if unmatched:
        query = query.where(col(EmailEvent.job_application_id).is_(None))
    return [_event_read(e) for e in session.exec(query).all()]


@router.patch("/api/email/events/{event_id}", response_model=EmailEventRead)
def assign(event_id: int, body: AssignRequest, session: SessionDep) -> EmailEventRead:
    """Link an email the matcher couldn't place, and apply what it says."""
    event = session.get(EmailEvent, event_id)
    if event is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"email {event_id} not found")
    application = session.get(JobApplication, body.job_application_id)
    if application is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "application not found")
    if event.job_application_id == application.id:
        return _event_read(event)
    event.job_application_id = application.id
    event.match_reason = "assigned by you"
    if event.detected_status:
        apply_event(
            session,
            application,
            ApplicationStatus(event.detected_status),
            event.received_at,
            event.subject,
        )
    session.add_all([event, application])
    session.commit()
    session.refresh(event)
    return _event_read(event)


@router.get("/api/applications/{application_id}/emails", response_model=list[EmailEventRead])
def application_emails(application_id: int, session: SessionDep) -> list[EmailEventRead]:
    rows = session.exec(
        select(EmailEvent)
        .where(EmailEvent.job_application_id == application_id)
        .order_by(col(EmailEvent.received_at).desc())
    ).all()
    return [_event_read(e) for e in rows]


def connected_providers(store: TokenStore) -> list[str]:
    return [name for name in SPECS if store.load(name) is not None]
