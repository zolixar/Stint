"""Apply classified emails to applications.

Statuses only move forward through the pipeline (an old "we received your application"
never undoes an interview), except that a rejection always lands. Each provider message is
recorded once. Only recruiting emails are stored, and only their metadata: never a body.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime

from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, select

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
from app.services.email.classify import MailMessage, classify
from app.services.email.match import match_application

S = ApplicationStatus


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


def apply_event(
    session: Session,
    application: JobApplication,
    detected: ApplicationStatus,
    received_at: datetime,
    subject: str,
) -> ChangeRead | None:
    assert application.id is not None
    if application.last_email_at is None or received_at > application.last_email_at:
        application.last_email_at = received_at
    previous = application.status
    new = next_status(previous, detected)
    # A rejection that is older than your last manual change doesn't undo it.
    latest_manual = session.exec(
        select(StatusEvent)
        .where(
            StatusEvent.job_application_id == application.id,
            StatusEvent.source == StatusSource.MANUAL,
        )
        .order_by(col(StatusEvent.changed_at).desc())
    ).first()
    older_than_manual = latest_manual is not None and received_at < latest_manual.changed_at
    if older_than_manual and detected == S.REJECTED and previous != S.GHOSTED:
        new = None
    existing_event = session.exec(
        select(StatusEvent).where(
            StatusEvent.job_application_id == application.id,
            StatusEvent.source == StatusSource.EMAIL,
            StatusEvent.to_status == detected,
            StatusEvent.changed_at == received_at,
        )
    ).first()
    if existing_event is None and (new is not None or detected not in (S.SAVED, S.APPLIED)):
        # Kept even when the status doesn't move: an interview email found after the rejection
        # still shows that the application got that far.
        session.add(
            StatusEvent(
                job_application_id=application.id,
                from_status=previous if new is not None else None,
                to_status=detected,
                source=StatusSource.EMAIL,
                changed_at=received_at,
            )
        )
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


def apply_messages(
    session: Session,
    provider: EmailProvider,
    messages: Iterable[MailMessage],
    *,
    pre_skipped: int = 0,
) -> SyncReportRead:
    report = new_report(provider.value, already_seen=pre_skipped)
    seen = set(
        session.exec(
            select(EmailEvent.provider_message_id).where(EmailEvent.provider == provider)
        ).all()
    )
    applications = list(session.exec(select(JobApplication)).all())
    batch = list(messages)
    report.scanned += len(batch)
    for msg in sorted(batch, key=lambda m: m.received_at):  # oldest first: stages in order
        if msg.provider_message_id in seen:
            report.already_seen += 1
            continue
        verdict = classify(msg)
        if verdict is None:
            continue
        report.relevant += 1
        match = match_application(msg, applications)
        event = EmailEvent(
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
        session.add(event)
        seen.add(msg.provider_message_id)
        if match:
            change = apply_event(
                session, match.application, verdict.status, msg.received_at, msg.subject
            )
            session.add(match.application)
            if change:
                report.changes.append(change)
        else:
            report.unmatched += 1
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
    return report
