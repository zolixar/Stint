"""Interview prep brief for one application, as JSON or a one-page PDF."""

from __future__ import annotations

import re
from dataclasses import asdict
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import Session, col, select

from app.api.deps import SessionDep, SettingsDep
from app.models import EmailEvent, JobApplication, MasterResume, ResumeVersion, utcnow
from app.schemas.resume import ResumeDocument
from app.services.brief import Brief, build_brief
from app.services.compiler import BRIEF_TEMPLATE, compile_typst

router = APIRouter(prefix="/api/applications", tags=["interview-brief"])


class EvidenceRead(BaseModel):
    where: str
    ref: str
    text: str


class RequirementRead(BaseModel):
    keyword: str
    coverage: Literal["shown", "cut", "missing"]
    evidence: list[EvidenceRead]


class TimelineRead(BaseModel):
    received_at: datetime
    subject: str
    detected_status: str | None


class BriefRead(BaseModel):
    application_id: int
    company: str
    role: str
    status: str
    applied_at: datetime | None
    version_id: int | None
    version_pdf_sha256: str | None
    jd_markdown: str | None
    requirements: list[RequirementRead]
    timeline: list[TimelineRead]
    notes: list[str]
    pdf_url: str


def _brief(session: Session, application_id: int) -> Brief:
    application = session.get(JobApplication, application_id)
    if application is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"application {application_id} not found")
    # "Sent" means the newest version that was compiled to a PDF; drafts come last.
    version = session.exec(
        select(ResumeVersion)
        .where(ResumeVersion.job_application_id == application_id)
        .order_by(
            col(ResumeVersion.pdf_sha256).is_(None),
            col(ResumeVersion.created_at).desc(),
        )
    ).first()
    master_row = (
        session.get(MasterResume, version.master_id)
        if version
        else session.exec(select(MasterResume).order_by(col(MasterResume.id))).first()
    )
    master = ResumeDocument.model_validate(master_row.structured_json) if master_row else None
    events = session.exec(
        select(EmailEvent).where(EmailEvent.job_application_id == application_id)
    ).all()
    return build_brief(application, master, version, events)


@router.get("/{application_id}/brief", response_model=BriefRead)
def get_brief(application_id: int, session: SessionDep) -> BriefRead:
    brief = _brief(session, application_id)
    return BriefRead(**asdict(brief), pdf_url=f"/api/applications/{application_id}/brief.pdf")


def _day(dt: datetime | None) -> str | None:
    return f"{dt.strftime('%b')} {dt.day}, {dt.year}" if dt else None


def _safe_filename(company: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", company.lower()).strip("-")[:60]
    return f"brief-{slug or 'application'}.pdf"


@router.get("/{application_id}/brief.pdf", response_class=FileResponse)
def brief_pdf(application_id: int, session: SessionDep, settings: SettingsDep) -> FileResponse:
    brief = _brief(session, application_id)
    data: dict[str, Any] = {
        "company": brief.company,
        "role": brief.role,
        "status": brief.status,
        "applied_at": _day(brief.applied_at),
        "version_id": brief.version_id,
        "pdf_sha": brief.version_pdf_sha256[:10] if brief.version_pdf_sha256 else None,
        "generated": _day(utcnow()),
        "notes": brief.notes,
        "requirements": [asdict(r) for r in brief.requirements],
        "timeline": [
            {"date": _day(t.received_at), "subject": t.subject, "status": t.detected_status}
            for t in brief.timeline
        ],
        "jd": brief.jd_markdown,
    }
    out = settings.data_dir / "briefs" / f"application-{application_id}.pdf"
    compile_typst(data, out, settings, template=BRIEF_TEMPLATE)
    return FileResponse(
        out,
        media_type="application/pdf",
        filename=_safe_filename(brief.company),
        content_disposition_type="inline",
    )
