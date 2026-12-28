from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, func, select
from starlette.concurrency import run_in_threadpool

from app.api.deps import SessionDep, get_or_404
from app.models import MasterResume, ResumeVersion, utcnow
from app.schemas.api import (
    ImportedResume,
    MasterResumeCreate,
    MasterResumeRead,
    MasterResumeSummary,
    MasterResumeUpdate,
)
from app.schemas.resume import ResumeDocument
from app.services.resume_import import ResumeImportError, read_resume_pdf

router = APIRouter(prefix="/api/master-resumes", tags=["master-resumes"])

MAX_IMPORT_BYTES = 10_000_000


def _get(session: Session, master_id: int) -> MasterResume:
    return get_or_404(session, MasterResume, master_id, "master resume")


@router.get("", response_model=list[MasterResumeSummary])
def list_master_resumes(session: SessionDep) -> list[MasterResumeSummary]:
    rows = session.exec(select(MasterResume).order_by(col(MasterResume.updated_at).desc())).all()
    return [
        MasterResumeSummary(
            **m.model_dump(),
            bullet_count=sum(
                1 for _ in ResumeDocument.model_validate(m.structured_json).iter_bullets()
            ),
        )
        for m in rows
    ]


@router.post("", response_model=MasterResumeRead, status_code=status.HTTP_201_CREATED)
def create_master_resume(body: MasterResumeCreate, session: SessionDep) -> MasterResume:
    master = MasterResume(
        name=body.name, structured_json=body.structured_json.model_dump(mode="json")
    )
    session.add(master)
    session.commit()
    session.refresh(master)
    return master


async def _read_pdf(request: Request) -> bytes:
    """The request's body, given up on as soon as it is too large to be a resume."""
    too_large = ResumeImportError("This PDF is larger than 10 MB. Export a smaller copy.")
    declared = request.headers.get("content-length", "")
    if declared.isdecimal() and int(declared) > MAX_IMPORT_BYTES:
        raise too_large
    pdf = bytearray()
    async for chunk in request.stream():
        pdf += chunk
        if len(pdf) > MAX_IMPORT_BYTES:
            raise too_large
    return bytes(pdf)


@router.post(
    "/import",
    response_model=ImportedResume,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/pdf": {
                    "schema": {
                        "type": "string",
                        "contentMediaType": "application/octet-stream",
                        "title": "Pdf",
                    }
                }
            },
        }
    },
)
async def import_resume(request: Request) -> ImportedResume:
    """Read a resume PDF into a draft to check and complete. Nothing is saved."""
    return await run_in_threadpool(read_resume_pdf, await _read_pdf(request))


@router.get("/{master_id}", response_model=MasterResumeRead)
def get_master_resume(master_id: int, session: SessionDep) -> MasterResume:
    return _get(session, master_id)


@router.put("/{master_id}", response_model=MasterResumeRead)
def update_master_resume(
    master_id: int, body: MasterResumeUpdate, session: SessionDep
) -> MasterResume:
    """Edit the verified master. Only ever called by the user; tailoring never writes here."""
    master = _get(session, master_id)
    if body.name is not None:
        master.name = body.name
    if body.structured_json is not None:
        master.structured_json = body.structured_json.model_dump(mode="json")
    master.updated_at = utcnow()
    session.add(master)
    session.commit()
    session.refresh(master)
    return master


@router.delete("/{master_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_master_resume(master_id: int, session: SessionDep) -> Response:
    master = _get(session, master_id)
    versions = session.exec(
        select(func.count()).select_from(ResumeVersion).where(ResumeVersion.master_id == master_id)
    ).one()
    if versions:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This resume can't be deleted: versions made from it are your record of what you sent.",
        )
    session.delete(master)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This resume can't be deleted: a version was just made from it.",
        ) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
