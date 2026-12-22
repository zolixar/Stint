"""Collects what a phone needs to work offline: each application, its job description, the
exact PDFs that belong to it, and its history."""

from __future__ import annotations

import contextlib
from collections import defaultdict
from pathlib import Path

from sqlmodel import Session, col, select

from app.models import JobApplication, LibraryFile, ResumeVersion, StatusEvent
from app.schemas.mobile import MobileApplication, MobileDocument, MobileHistoryItem
from app.services.compiler import sha256_file


def _size(path: Path) -> int | None:
    try:
        return path.stat().st_size
    except OSError:
        return None


def stored_documents(
    session: Session, application_id: int | None = None
) -> dict[int, dict[str, MobileDocument]]:
    """PDFs linked to an application, by application and then by content hash. The same bytes
    found both as a version and in a watched folder count once, as the version."""
    found: dict[int, dict[str, MobileDocument]] = defaultdict(dict)

    versions = (
        select(ResumeVersion)
        .where(
            col(ResumeVersion.job_application_id).is_not(None),
            col(ResumeVersion.pdf_sha256).is_not(None),
        )
        .order_by(col(ResumeVersion.created_at), col(ResumeVersion.id))
    )
    files = (
        select(LibraryFile)
        .where(col(LibraryFile.job_application_id).is_not(None))
        .order_by(col(LibraryFile.first_seen_at), col(LibraryFile.id))
    )
    if application_id is not None:
        versions = versions.where(ResumeVersion.job_application_id == application_id)
        files = files.where(LibraryFile.job_application_id == application_id)

    for v in session.exec(versions).all():
        if v.job_application_id is None or not v.pdf_sha256 or not v.compiled_pdf_path:
            continue
        if (size := _size(Path(v.compiled_pdf_path))) is None:
            continue
        found[v.job_application_id][v.pdf_sha256] = MobileDocument(
            sha256=v.pdf_sha256,
            name=f"Resume version {v.id}",
            kind="compiled",
            size_bytes=size,
            created_at=v.created_at,
        )
    for f in session.exec(files).all():
        if f.job_application_id is None or (size := _size(Path(f.stored_path))) is None:
            continue
        found[f.job_application_id].setdefault(
            f.sha256,
            MobileDocument(
                sha256=f.sha256,
                name=f.name,
                kind="folder",
                size_bytes=size,
                created_at=f.first_seen_at,
            ),
        )
    return found


def find_pdf(session: Session, sha256: str) -> Path | None:
    """The file with exactly these bytes. Only PDFs linked to an application can be fetched,
    whatever else is on disk."""
    versions = session.exec(
        select(ResumeVersion.compiled_pdf_path).where(
            col(ResumeVersion.job_application_id).is_not(None), ResumeVersion.pdf_sha256 == sha256
        )
    ).all()
    files = session.exec(
        select(LibraryFile.stored_path).where(
            col(LibraryFile.job_application_id).is_not(None), LibraryFile.sha256 == sha256
        )
    ).all()
    for stored in [*versions, *files]:
        with contextlib.suppress(OSError):
            if stored and sha256_file(Path(stored)) == sha256:
                return Path(stored)
    return None


def applications_for_phone(
    session: Session, application_id: int | None = None
) -> list[MobileApplication]:
    query = select(JobApplication).order_by(col(JobApplication.id))
    events = select(StatusEvent).order_by(col(StatusEvent.changed_at), col(StatusEvent.id))
    if application_id is not None:
        query = query.where(JobApplication.id == application_id)
        events = events.where(StatusEvent.job_application_id == application_id)

    history: dict[int, list[MobileHistoryItem]] = defaultdict(list)
    for e in session.exec(events).all():
        history[e.job_application_id].append(
            MobileHistoryItem(to_status=e.to_status, source=e.source, changed_at=e.changed_at)
        )
    pdfs = stored_documents(session, application_id)

    rows: list[MobileApplication] = []
    for a in session.exec(query).all():
        assert a.id is not None
        documents = pdfs.get(a.id, {}).values()
        rows.append(
            MobileApplication(
                id=a.id,
                company=a.company,
                role=a.role,
                status=a.status,
                job_url=a.job_url,
                description=a.archived_jd_markdown,
                applied_at=a.applied_at,
                next_follow_up_at=a.next_follow_up_at,
                last_email_at=a.last_email_at,
                updated_at=a.updated_at,
                documents=sorted(documents, key=lambda d: (d.created_at, d.sha256), reverse=True),
                history=history.get(a.id, []),
            )
        )
    return rows
