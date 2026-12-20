"""Moving an application through the pipeline by hand, from the web app or the phone."""

from __future__ import annotations

from datetime import datetime

from sqlmodel import Session

from app.models import ApplicationStatus, JobApplication, StatusEvent, StatusSource


def change_status(
    session: Session, application: JobApplication, to: ApplicationStatus, at: datetime
) -> None:
    """Set the status and record the step. ``at`` is when you made the change, which for a
    phone that was offline is earlier than when it reaches us."""
    assert application.id is not None
    if application.status != to:
        session.add(
            StatusEvent(
                job_application_id=application.id,
                from_status=application.status,
                to_status=to,
                source=StatusSource.MANUAL,
                changed_at=at,
            )
        )
        application.status = to
    if to != ApplicationStatus.SAVED and application.applied_at is None:
        application.applied_at = at
