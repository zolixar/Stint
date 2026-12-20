"""PDFs versioned from the watched folders (~/Resumes, ~/Job Applications)."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.api.deps import SessionDep, SettingsDep
from app.models import JobApplication
from app.models.library_file import LibraryFile
from app.services.watcher import files_for, scan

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


def _read(f: LibraryFile) -> LibraryFileRead:
    assert f.id is not None
    return LibraryFileRead(name=Path(f.source_path).name, **f.model_dump())


@router.get("/status", response_model=LibraryStatus)
def library_status(request: Request, settings: SettingsDep) -> LibraryStatus:
    task = getattr(request.app.state, "watch_task", None)
    return LibraryStatus(
        watching=task is not None and not task.done(),
        folders=[FolderRead(path=str(d), exists=d.is_dir()) for d in settings.watch_dirs],
    )


@router.get("/files", response_model=list[LibraryFileRead])
def list_files(session: SessionDep, application_id: int | None = None) -> list[LibraryFileRead]:
    return [_read(f) for f in files_for(session, application_id)]


@router.post("/scan", response_model=list[LibraryFileRead])
def scan_now(session: SessionDep, settings: SettingsDep) -> list[LibraryFileRead]:
    """Look through the watched folders once and version anything new."""
    return [_read(f) for f in scan(session, settings)]


@router.patch("/files/{file_id}", response_model=LibraryFileRead)
def link(file_id: int, body: LinkRequest, session: SessionDep) -> LibraryFileRead:
    row = session.get(LibraryFile, file_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"file {file_id} not found")
    if (
        body.job_application_id is not None
        and session.get(JobApplication, body.job_application_id) is None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "application not found")
    row.job_application_id = body.job_application_id
    row.match_reason = "linked by you" if body.job_application_id else None
    session.add(row)
    session.commit()
    session.refresh(row)
    return _read(row)


@router.get("/files/{file_id}/pdf", response_class=FileResponse)
def file_pdf(file_id: int, session: SessionDep) -> FileResponse:
    row = session.get(LibraryFile, file_id)
    if row is None or not Path(row.stored_path).is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"file {file_id} not found")
    return FileResponse(
        row.stored_path,
        media_type="application/pdf",
        filename=Path(row.source_path).name,
        content_disposition_type="inline",
    )
