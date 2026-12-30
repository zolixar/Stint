"""Apply classified emails to applications.

Statuses only move forward through the pipeline (an old "we received your application"
never undoes an interview), except that a rejection always lands. Each provider message is
recorded once. Only recruiting emails are stored, and only their metadata: never a body.
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Iterable
from datetime import datetime
from pathlib import Path

from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlmodel import Session, select

from app.db import begin_write
from app.models import (
    STAGE_RANK,
    ApplicationStatus,
    EmailEvent,
    EmailProvider,
    JobApplication,
    StatusEvent,
    StatusSource,
    utcnow,
)
from app.schemas.email import ChangeRead, SyncReportRead, new_report
from app.services.email.classify import (
    ASSESSMENT_DOMAINS,
    RULES,
    Classification,
    MailMessage,
    classify,
)
from app.services.email.match import Match, match_application
from app.services.io import atomic_write_text

S = ApplicationStatus
log = logging.getLogger("stint.mail")


def next_status(
    current: ApplicationStatus, detected: ApplicationStatus
) -> ApplicationStatus | None:
    if current == detected:
        return None
    if detected == S.REJECTED:
        return S.REJECTED
    if current == S.REJECTED:
        return None
    if current == S.GHOSTED:
        return detected  # they wrote back after all
    if detected in STAGE_RANK and STAGE_RANK[detected] > STAGE_RANK.get(current, -1):
        return detected
    return None


def status_history(session: Session, application: JobApplication) -> list[StatusEvent]:
    return list(
        session.exec(
            select(StatusEvent).where(StatusEvent.job_application_id == application.id)
        ).all()
    )


def apply_event(
    session: Session,
    application: JobApplication,
    detected: ApplicationStatus,
    received_at: datetime,
    subject: str,
    history: list[StatusEvent] | None = None,
) -> ChangeRead | None:
    """Move the application as an email says. ``history`` is its status events, when the caller
    has them already; the new one is added to it."""
    assert application.id is not None
    if history is None:
        history = status_history(session, application)
    if application.last_email_at is None or received_at > application.last_email_at:
        application.last_email_at = received_at
    previous = application.status
    new = next_status(previous, detected)
    # A rejection that is older than your last manual change doesn't undo it.
    by_hand = [e.changed_at for e in history if e.source == StatusSource.MANUAL]
    older_than_manual = bool(by_hand) and received_at < max(by_hand)
    if older_than_manual and detected == S.REJECTED and previous != S.GHOSTED:
        new = None
    recorded = any(_is_step(e, detected, received_at) for e in history)
    if not recorded and (new is not None or detected not in (S.SAVED, S.APPLIED)):
        # Kept even when the status doesn't move: an interview email found after the rejection
        # still shows that the application got that far.
        step = StatusEvent(
            job_application_id=application.id,
            from_status=previous if new is not None else None,
            to_status=detected,
            source=StatusSource.EMAIL,
            changed_at=received_at,
        )
        session.add(step)
        history.append(step)
    if new is None:
        return None
    application.status = new
    if new != S.SAVED and application.applied_at is None:
        application.applied_at = received_at
    application.updated_at = utcnow()
    return ChangeRead(
        application_id=application.id,
        company=application.company,
        from_status=previous.value,
        to_status=new.value,
        subject=subject,
        received_at=received_at,
    )


def _is_step(event: StatusEvent, to: str, at: datetime) -> bool:
    return event.source == StatusSource.EMAIL and event.to_status == to and event.changed_at == at


def undo_event(session: Session, application: JobApplication, email: EmailEvent) -> None:
    """Take back what ``email`` did, because it turned out to be about another application.
    Call it after the email has been moved there."""
    remaining = session.exec(
        select(EmailEvent).where(
            EmailEvent.job_application_id == application.id, EmailEvent.id != email.id
        )
    ).all()
    application.last_email_at = max((e.received_at for e in remaining), default=None)
    said_twice = any(
        e.detected_status == email.detected_status and e.received_at == email.received_at
        for e in remaining
    )
    if email.detected_status is None or said_twice:
        return
    history = status_history(session, application)
    for step in [e for e in history if _is_step(e, email.detected_status, email.received_at)]:
        moved_it = step.from_status is not None and application.status == step.to_status
        # Anything recorded later was decided knowing this status, so it stays.
        is_last = not any(
            e is not step and e.changed_at >= step.changed_at and e.from_status is not None
            for e in history
        )
        if moved_it and is_last and step.from_status is not None:
            application.status = step.from_status
            if step.from_status == S.SAVED and application.applied_at == email.received_at:
                application.applied_at = None
        session.delete(step)
    application.updated_at = utcnow()


# --------------------------------------------------------------------------- a batch


def seen_ids(session: Session, provider: EmailProvider) -> set[str]:
    return set(
        session.exec(
            select(EmailEvent.provider_message_id).where(EmailEvent.provider == provider)
        ).all()
    )


class OtherMail:
    """Ids of messages that turned out not to be about a job, so a sync doesn't download them
    again. Only ids: nothing about what they say. Changing the rules starts over."""

    LIMIT = 5000

    def __init__(self, data_dir: Path, provider: str) -> None:
        self._file = data_dir / "cache" / "mail" / f"{provider}.json"
        rules = "\n".join(
            [*(f"{status} {pattern.pattern}" for status, _, pattern in RULES), *ASSESSMENT_DOMAINS]
        )
        self._rules = hashlib.sha256(rules.encode()).hexdigest()[:16]

    def load(self) -> list[str]:
        try:
            saved = json.loads(self._file.read_text("utf-8"))
            if saved["rules"] == self._rules:
                return [i for i in saved["ids"] if isinstance(i, str)]
        except (OSError, ValueError, KeyError, TypeError):
            pass
        return []

    def add(self, ids: Iterable[str]) -> None:
        if new := list(ids):
            kept = list(dict.fromkeys([*self.load(), *new]))[-self.LIMIT :]
            data = json.dumps({"rules": self._rules, "ids": kept})
            atomic_write_text(self._file, data, mode=0o600)

    def forget(self) -> None:
        self._file.unlink(missing_ok=True)


def _record(
    session: Session,
    provider: EmailProvider,
    msg: MailMessage,
    verdict: Classification,
    match: Match | None,
    histories: dict[int, list[StatusEvent]],
) -> ChangeRead | None:
    session.add(
        EmailEvent(
            job_application_id=match.application.id if match else None,
            provider=provider,
            provider_message_id=msg.provider_message_id,
            sender=msg.sender[:320],
            subject=msg.subject[:998],
            detected_status=verdict.status.value,
            received_at=msg.received_at,
            classification_reason=f'{verdict.rule}: "{verdict.evidence}"',
            match_reason=match.reason if match else None,
        )
    )
    if match is None:
        return None
    application = match.application
    assert application.id is not None
    if application.id not in histories:
        histories[application.id] = status_history(session, application)
    session.add(application)
    return apply_event(
        session,
        application,
        verdict.status,
        msg.received_at,
        msg.subject,
        histories[application.id],
    )


def apply_messages(
    session: Session,
    provider: EmailProvider,
    messages: Iterable[MailMessage],
    *,
    pre_skipped: int = 0,
    seen: set[str] | None = None,
    not_about_jobs: list[str] | None = None,
) -> SyncReportRead:
    """Record what the messages say, all of it or nothing. A message that another copy of Stint
    recorded first is left out by itself.

    ``seen`` is :func:`seen_ids`, when the caller has it. The ids of messages that aren't about
    a job are added to ``not_about_jobs``."""
    report = new_report(provider.value, already_seen=pre_skipped)
    seen = seen_ids(session, provider) if seen is None else set(seen)
    relevant: list[tuple[MailMessage, Classification]] = []
    for msg in sorted(messages, key=lambda m: m.received_at):  # oldest first: stages in order
        report.scanned += 1
        if msg.provider_message_id in seen:
            report.already_seen += 1
            continue
        seen.add(msg.provider_message_id)
        if verdict := classify(msg):
            relevant.append((msg, verdict))
        elif not_about_jobs is not None:
            not_about_jobs.append(msg.provider_message_id)
    if not relevant:
        return report

    try:
        # No application can be deleted or moved by hand between being matched and being saved.
        begin_write(session)
        applications = list(session.exec(select(JobApplication)).all())
        histories: dict[int, list[StatusEvent]] = {}
        for msg, verdict in relevant:
            match = match_application(msg, applications)
            try:
                with session.begin_nested():
                    change = _record(session, provider, msg, verdict, match, histories)
            except IntegrityError:
                histories.clear()
                report.already_seen += 1
                continue
            report.relevant += 1
            report.unmatched += match is None
            if change:
                report.changes.append(change)
        session.commit()
    except SQLAlchemyError as exc:
        session.rollback()
        log.error("couldn't save what a mail sync found: %s", exc)
        problem = "What the emails say couldn't be saved. Sync again."
        return new_report(provider.value, error=problem)
    return report
