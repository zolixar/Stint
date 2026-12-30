"""Read-only mail sync: connect accounts, sync, and review what was matched."""

from __future__ import annotations

import html
import threading
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError
from sqlmodel import Session, col, select

from app.api.deps import SessionDep, SettingsDep, TransportDep, get_or_404
from app.config import Settings
from app.models import ApplicationStatus, EmailEvent, EmailProvider, JobApplication
from app.schemas.email import EmailEventRead, SyncReportRead, new_report
from app.services.email.providers import (
    SPECS,
    MailError,
    NotConfigured,
    PendingAuths,
    ProviderName,
    authorize_url,
    client_credentials,
    default_since,
    exchange_code,
    mailbox,
    since_last_sync,
)
from app.services.email.sync import (
    OtherMail,
    apply_event,
    apply_messages,
    seen_ids,
    undo_event,
)
from app.services.email.tokens import TokenStore, TokenStoreError

router = APIRouter(tags=["email"])
# The keychain is shared by everything in this process, so these are too. Whoever changes an
# account waits for a sync that is still running with it.
_PROVIDER_LOCKS: dict[str, threading.Lock] = {name: threading.Lock() for name in SPECS}


def get_store(request: Request) -> TokenStore:
    store: TokenStore = request.app.state.token_store
    return store


def get_pending(request: Request) -> PendingAuths:
    pending: PendingAuths = request.app.state.oauth_pending
    return pending


StoreDep = Annotated[TokenStore, Depends(get_store)]
PendingDep = Annotated[PendingAuths, Depends(get_pending)]


class AccountRead(BaseModel):
    provider: ProviderName
    configured: bool
    connected: bool
    account: str | None
    last_sync_at: datetime | None
    setup_hint: str
    error: str | None = Field(
        description="Why it isn't known whether this account is connected: a locked keychain"
    )


class ConnectResponse(BaseModel):
    authorize_url: str


class SyncRequest(BaseModel):
    days: int = Field(default=30, ge=1, le=365)
    provider: ProviderName | None = None


class AssignRequest(BaseModel):
    job_application_id: int


@router.get("/api/email/accounts", response_model=list[AccountRead])
def accounts(settings: SettingsDep, store: StoreDep) -> list[AccountRead]:
    out: list[AccountRead] = []
    for name, spec in SPECS.items():
        try:
            client_credentials(name, settings)
            configured = True
        except NotConfigured:
            configured = False
        record, problem = None, None
        try:
            record = store.load(name)
        except TokenStoreError as exc:
            problem = str(exc)
        last = record.get("last_sync_at") if record else None
        out.append(
            AccountRead(
                provider=name,
                configured=configured,
                connected=record is not None,
                account=record.get("account") if record else None,
                last_sync_at=datetime.fromisoformat(last) if last else None,
                setup_hint=spec.setup_hint,
                error=problem,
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
    attempt = pending.take(state)
    if attempt is None:
        return _page("Sign-in expired", "Start connecting again from Stint.")
    if error or not code:
        return _page("Not connected", f"The provider reported: {error or 'no code'}.")
    try:
        record = exchange_code(
            attempt, code, settings, store, transport, lock=_PROVIDER_LOCKS[attempt.provider]
        )
        with _PROVIDER_LOCKS[attempt.provider]:
            OtherMail(settings.data_dir, attempt.provider).forget()
    except MailError as exc:
        return _page("Not connected", str(exc))
    return _page(
        "Connected",
        f"Stint can now read {record['account']} (read-only). You can close this tab.",
    )


@router.post("/api/email/{provider}/disconnect", status_code=204)
def disconnect(provider: ProviderName, settings: SettingsDep, store: StoreDep) -> None:
    with _PROVIDER_LOCKS[provider]:
        try:
            store.delete(provider)
        except TokenStoreError as exc:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from exc
        OtherMail(settings.data_dir, provider).forget()


def run_sync(
    session: Session,
    settings: Settings,
    store: TokenStore,
    days: int | None = None,
    only: ProviderName | None = None,
    transport: httpx.BaseTransport | None = None,
) -> list[SyncReportRead]:
    """Read mail from the last ``days``, or since the last sync when omitted."""
    results: list[SyncReportRead] = []
    for name in SPECS:
        if only and name != only:
            continue
        with _PROVIDER_LOCKS[name]:
            try:
                record = store.load(name)
                if record is None:
                    continue
                box = mailbox(name, settings, store, transport, record=record)
                started = datetime.now(UTC)
                provider_enum = EmailProvider(name)
                seen = seen_ids(session, provider_enum)
                other = OtherMail(settings.data_dir, name)
                since = since_last_sync(record) if days is None else default_since(days)
                fetched = list(box.messages(since, skip_ids=seen | set(other.load())))
                not_about_jobs: list[str] = []
                report = apply_messages(
                    session,
                    provider_enum,
                    fetched,
                    pre_skipped=box.skipped,
                    seen=seen,
                    not_about_jobs=not_about_jobs,
                )
                results.append(report)
                if report.error is None:  # otherwise the next sync has to start here again
                    other.add(not_about_jobs)
                    updated = (
                        {**box.record, "last_sync_at": started.isoformat()}
                        if not box.truncated
                        else dict(box.record)
                    )
                    try:
                        store.save(name, updated)
                    except TokenStoreError as exc:
                        report.error = str(exc)
            except (MailError, NotConfigured, TokenStoreError) as exc:
                results.append(new_report(name, error=str(exc)))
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
    return run_sync(session, settings, store, body.days, body.provider, transport)


@router.get("/api/email/events", response_model=list[EmailEventRead])
def events(
    session: SessionDep,
    unmatched: bool = False,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> Sequence[EmailEvent]:
    query = select(EmailEvent).order_by(col(EmailEvent.received_at).desc()).limit(limit)
    if unmatched:
        query = query.where(col(EmailEvent.job_application_id).is_(None))
    return session.exec(query).all()


@router.patch("/api/email/events/{event_id}", response_model=EmailEventRead)
def assign(event_id: int, body: AssignRequest, session: SessionDep) -> EmailEvent:
    """Link an email the matcher couldn't place, and apply what it says."""
    event = get_or_404(session, EmailEvent, event_id, "email")
    application = get_or_404(session, JobApplication, body.job_application_id, "application")
    if event.job_application_id == application.id:
        return event
    previous = (
        session.get(JobApplication, event.job_application_id) if event.job_application_id else None
    )
    event.job_application_id = application.id
    event.match_reason = "assigned by you"
    if previous is not None:
        undo_event(session, previous, event)
        session.add(previous)
    if event.detected_status:
        apply_event(
            session,
            application,
            ApplicationStatus(event.detected_status),
            event.received_at,
            event.subject,
        )
    session.add_all([event, application])
    try:
        session.commit()
    except (IntegrityError, StaleDataError) as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "This application was just deleted."
        ) from exc
    session.refresh(event)
    return event


@router.get("/api/applications/{application_id}/emails", response_model=list[EmailEventRead])
def application_emails(application_id: int, session: SessionDep) -> Sequence[EmailEvent]:
    rows = session.exec(
        select(EmailEvent)
        .where(EmailEvent.job_application_id == application_id)
        .order_by(col(EmailEvent.received_at).desc())
    ).all()
    return rows
