from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, func, select

from app.api.deps import SessionDep, get_or_404
from app.models import MasterResume, ResumeVersion, utcnow
from app.schemas.api import (
    MasterResumeCreate,
    MasterResumeRead,
    MasterResumeSummary,
    MasterResumeUpdate,
)
from app.schemas.resume import ResumeDocument

router = APIRouter(prefix="/api/master-resumes", tags=["master-resumes"])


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
            f"master resume {master_id} has {versions} version(s); they are the record of what "
            "was sent and are kept, so the master cannot be deleted.",
        )
    session.delete(master)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"master resume {master_id} has linked versions and cannot be deleted.",
        ) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
