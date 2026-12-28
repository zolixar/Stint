"""PDFs versioned from the watched folders (~/Resumes, ~/Job Applications)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlmodel import col, select

from app.api.deps import PDF_HEADERS, SessionDep, SettingsDep, get_or_404
from app.models import JobApplication
from app.models.library_file import LibraryFile
from app.services.compiler import sha256_file
from app.services.watcher import scan

router = APIRouter(prefix="/api/library", tags=["library"])


class FolderRead(BaseModel):
    path: str
    exists: bool


class LibraryStatus(BaseModel):
    watching: bool
    folders: list[FolderRead]


class LibraryFileRead(BaseModel):
    id: int
    name: str
    source_path: str
    sha256: str
    revision: int
    size_bytes: int
    page_count: int | None
    first_seen_at: datetime
    resume_version_id: int | None
    job_application_id: int | None
    match_reason: str | None


class LinkRequest(BaseModel):
    job_application_id: int | None


@router.get("/status", response_model=LibraryStatus)
def library_status(request: Request, settings: SettingsDep) -> LibraryStatus:
    task = getattr(request.app.state, "watch_task", None)
    return LibraryStatus(
        watching=task is not None and not task.done(),
        folders=[FolderRead(path=str(d), exists=d.is_dir()) for d in settings.watch_dirs],
    )


@router.get("/files", response_model=list[LibraryFileRead])
def list_files(session: SessionDep, application_id: int | None = None) -> Sequence[LibraryFile]:
    query = select(LibraryFile).order_by(col(LibraryFile.first_seen_at).desc())
    if application_id is not None:
        query = query.where(LibraryFile.job_application_id == application_id)
    return session.exec(query).all()


@router.post("/scan", response_model=list[LibraryFileRead])
def scan_now(session: SessionDep, settings: SettingsDep) -> list[LibraryFile]:
    """Look through the watched folders once and version anything new."""
    return scan(session, settings)


@router.patch("/files/{file_id}", response_model=LibraryFileRead)
def link(file_id: int, body: LinkRequest, session: SessionDep) -> LibraryFile:
    row = get_or_404(session, LibraryFile, file_id, "file")
    if body.job_application_id is not None:
        get_or_404(session, JobApplication, body.job_application_id, "application")
    row.job_application_id = body.job_application_id
    row.match_reason = "linked by you" if body.job_application_id else None
    session.add(row)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "This application was just deleted."
        ) from exc
    session.refresh(row)
    return row


@router.get("/files/{file_id}/pdf", response_class=FileResponse)
def file_pdf(file_id: int, session: SessionDep, settings: SettingsDep) -> FileResponse:
    row = get_or_404(session, LibraryFile, file_id, "file")
    path = settings.locate(row.stored_path)
    try:
        intact = sha256_file(path) == row.sha256
    except OSError as exc:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"Stint's copy of {row.name} is missing."
        ) from exc
    if not intact:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Stint's copy of {row.name} was changed or damaged."
        )
    return FileResponse(
        path,
        headers=PDF_HEADERS,
        media_type="application/pdf",
        filename=row.name,
        content_disposition_type="inline",
    )
