"""Interview prep brief for one application, as JSON or a one-page PDF."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Header, Response, status
from fastapi.responses import FileResponse
from sqlmodel import Session, select

from app.api.deps import (
    PDF_HEADERS,
    SessionDep,
    SettingsDep,
    etag_matches,
    get_or_404,
)
from app.config import Settings
from app.models import EmailEvent, JobApplication, MasterResume, utcnow
from app.schemas.brief import BriefRead
from app.schemas.resume import ResumeDocument
from app.services.brief import build_brief, latest_version
from app.services.compiler import BRIEF_TEMPLATE, compile_typst
from app.services.pipeline import brief_files

router = APIRouter(prefix="/api/applications", tags=["interview-brief"])


def _brief(session: Session, application_id: int, master_id: int | None = None) -> BriefRead:
    application = get_or_404(session, JobApplication, application_id, "application")
    if master_id is not None:
        get_or_404(session, MasterResume, master_id, "master resume")
    version, master_row = latest_version(session, application_id, master_id)
    master = ResumeDocument.model_validate(master_row.structured_json) if master_row else None
    events = session.exec(
        select(EmailEvent).where(EmailEvent.job_application_id == application_id)
    ).all()
    return build_brief(application, master, version, events, master_row)


@router.get("/{application_id}/brief", response_model=BriefRead)
def get_brief(application_id: int, session: SessionDep, master_id: int | None = None) -> BriefRead:
    """Compared with the latest version made for this job, or else with your full resume. With
    ``master_id``, that resume and the versions made from it are the only ones that count."""
    return _brief(session, application_id, master_id)


def _day(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    local = dt.astimezone()  # the day it was here, as the dates on screen are
    return f"{local.strftime('%b')} {local.day}, {local.year}"


def _compared_with(brief: BriefRead) -> str | None:
    """What the brief was compared with. The time tells two versions of one day apart."""
    if brief.source == "full_resume":
        return f"Compared with your full resume, {brief.master_name}."
    if brief.version_created_at is None:
        return None
    made = brief.version_created_at.astimezone()
    kind = "latest built version" if brief.source == "built_version" else "draft without a PDF"
    time = made.strftime("%I:%M %p").lstrip("0")
    return f"Compared with the {kind}, made {_day(made)} at {time}."


def _safe_filename(company: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", company.lower()).strip("-")[:60]
    return f"brief-{slug or 'application'}.pdf"


def _cache_key(data: dict[str, Any]) -> str:
    digest = hashlib.sha256(BRIEF_TEMPLATE.read_bytes())
    digest.update(json.dumps(data, sort_keys=True).encode())
    return digest.hexdigest()


def _built(settings: Settings, application_id: int, data: dict[str, Any], key: str) -> bytes:
    """The PDF for this content. Built once and kept until the content or the template changes."""
    folder = settings.data_dir / "briefs"
    out = folder / f"application-{application_id}-{key[:16]}.pdf"
    for attempt in range(2):
        try:
            return out.read_bytes()
        except OSError:
            compile_typst(data, out, settings, template=BRIEF_TEMPLATE)
            try:
                pdf = out.read_bytes()
            except OSError:
                if attempt == 1:
                    raise
                continue
            for old in brief_files(settings, application_id):
                if old != out:
                    old.unlink(missing_ok=True)
            return pdf
    raise AssertionError("unreachable")


@router.get("/{application_id}/brief.pdf", response_class=FileResponse)
def brief_pdf(
    application_id: int,
    session: SessionDep,
    settings: SettingsDep,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    brief = _brief(session, application_id)
    data: dict[str, Any] = {
        "company": brief.company,
        "role": brief.role,
        "status": brief.status,
        "applied_at": _day(brief.applied_at),
        "compared_with": _compared_with(brief),
        "generated": _day(utcnow()),
        "notes": brief.notes,
        "requirements": [r.model_dump() for r in brief.requirements],
        "timeline": [
            {"date": _day(t.received_at), "subject": t.subject, "status": t.detected_status}
            for t in brief.timeline
        ],
        "jd": brief.jd_markdown,
    }
    key = _cache_key(data)
    headers = {
        **PDF_HEADERS,
        "ETag": f'"{key}"',
        "Cache-Control": "private, no-cache",  # keep it, but ask each time whether it changed
        "Content-Disposition": f'inline; filename="{_safe_filename(brief.company)}"',
    }
    if etag_matches(if_none_match, headers["ETag"]):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    pdf = _built(settings, application_id, data, key)
    return Response(pdf, media_type="application/pdf", headers=headers)
