"""Moving an application through the pipeline by hand, and taking it out again."""

from __future__ import annotations

import shutil
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path

from sqlmodel import Session, col, delete, update

from app.config import Settings
from app.models import (
    ApplicationStatus,
    EmailEvent,
    JobApplication,
    JobSnapshot,
    LibraryFile,
    StatusEvent,
    StatusSource,
)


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


def erase_applications(session: Session, ids: Sequence[int]) -> None:
    """Delete applications with their history. Emails and PDFs that were linked to them stay,
    unlinked. The caller commits, then calls :func:`erase_application_files`."""
    for linked in (EmailEvent, LibraryFile):
        session.exec(
            update(linked)
            .where(col(linked.job_application_id).in_(ids))
            .values(job_application_id=None, match_reason=None)
        )
    for owned in (StatusEvent, JobSnapshot):
        session.exec(delete(owned).where(col(owned.job_application_id).in_(ids)))
    session.exec(delete(JobApplication).where(col(JobApplication.id).in_(ids)))


def brief_files(settings: Settings, application_id: int) -> list[Path]:
    """The saved interview briefs of an application, whichever way they were named."""
    folder = settings.data_dir / "briefs"
    return [
        folder / f"application-{application_id}.pdf",
        *folder.glob(f"application-{application_id}-*.pdf"),
    ]


def erase_application_files(settings: Settings, ids: Sequence[int]) -> None:
    """The saved listing pages and interview briefs of deleted applications."""
    for application_id in ids:
        folder = settings.snapshot_dir / f"application-{application_id}"
        shutil.rmtree(folder, ignore_errors=True)
        for brief in brief_files(settings, application_id):
            brief.unlink(missing_ok=True)
