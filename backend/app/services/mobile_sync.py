"""Collects what a phone needs to work offline: each application, its job description, the
exact PDFs that belong to it, and its history."""

from __future__ import annotations

import contextlib
from collections import defaultdict
from pathlib import Path

from sqlalchemy import select as select_columns
from sqlmodel import Session, col, select

from app.config import Settings
from app.models import (
    ApplicationStatus,
    JobApplication,
    LibraryFile,
    ResumeVersion,
    StatusEvent,
)
from app.schemas.mobile import (
    MobileApplication,
    MobileBrief,
    MobileDocument,
    MobileHistoryItem,
    MobileTalkingPoint,
)
from app.schemas.resume import ResumeDocument
from app.services.brief import build_brief, latest_version
from app.services.compiler import pdf_name, sha256_file


def _size(path: Path) -> int | None:
    try:
        return path.stat().st_size
    except OSError:
        return None


def stored_documents(
    session: Session, settings: Settings, application_id: int | None = None
) -> dict[int, dict[str, MobileDocument]]:
    """PDFs linked to an application, by application and then by content hash. The same bytes
    found both as a version and in a watched folder count once, as the version."""
    found: dict[int, dict[str, MobileDocument]] = defaultdict(dict)

    # Every sync asks for this, so not the complete resume: only the name on it.
    versions = (
        select_columns(
            col(ResumeVersion.job_application_id),
            col(ResumeVersion.pdf_sha256),
            col(ResumeVersion.compiled_pdf_path),
            col(ResumeVersion.created_at),
            col(ResumeVersion.tailored_json)["basics"]["name"].as_string(),
            col(JobApplication.company),
        )
        .join(JobApplication, col(JobApplication.id) == col(ResumeVersion.job_application_id))
        .where(
            col(ResumeVersion.pdf_sha256).is_not(None),
            col(ResumeVersion.compiled_pdf_path).is_not(None),
        )
        .order_by(col(ResumeVersion.created_at), col(ResumeVersion.id))
    )
    files = (
        select(LibraryFile)
        .where(col(LibraryFile.job_application_id).is_not(None))
        .order_by(col(LibraryFile.first_seen_at), col(LibraryFile.id))
    )
    if application_id is not None:
        versions = versions.where(col(ResumeVersion.job_application_id) == application_id)
        files = files.where(LibraryFile.job_application_id == application_id)

    for row in session.connection().execute(versions):
        owner, sha256, stored, created_at, person, company = row
        if owner is None or sha256 is None or stored is None:
            continue
        if (size := _size(settings.locate(stored))) is None:
            continue
        found[owner][sha256] = MobileDocument(
            sha256=sha256,
            name=pdf_name(person or "", company),
            kind="compiled",
            size_bytes=size,
            created_at=created_at,
        )
    for f in session.exec(files).all():
        if f.job_application_id is None:
            continue
        if (size := _size(settings.locate(f.stored_path))) is None:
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


def find_pdf(session: Session, settings: Settings, sha256: str) -> Path | None:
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
            if stored and sha256_file(path := settings.locate(stored)) == sha256:
                return path
    return None


def _brief(session: Session, application: JobApplication) -> MobileBrief | None:
    """What to have in mind in the waiting room, for an application that got to an interview."""
    if application.status != ApplicationStatus.INTERVIEW or not application.archived_jd_markdown:
        return None
    assert application.id is not None
    version, master_row = latest_version(session, application.id)
    if master_row is None:
        return None
    master = ResumeDocument.model_validate(master_row.structured_json)
    brief = build_brief(application, master, version, [])
    points = [
        MobileTalkingPoint(
            keyword=r.keyword,
            coverage=r.coverage,
            evidence=r.evidence[0].text if r.evidence else None,
            evidences=[e.text for e in r.evidence[:3]],
        )
        for r in brief.requirements
    ]
    return MobileBrief(points=points, notes=brief.notes) if (points or brief.notes) else None


def applications_for_phone(
    session: Session, settings: Settings, application_id: int | None = None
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
    pdfs = stored_documents(session, settings, application_id)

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
                sample=a.sample,
                brief=_brief(session, a),
            )
        )
    return rows
