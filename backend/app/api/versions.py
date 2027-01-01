"""Resume versions: immutable content snapshots that get compiled and ATS-tested."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError
from sqlmodel import Session, col, select

from app.api.deps import PDF_HEADERS, SessionDep, SettingsDep, get_or_404
from app.config import Settings
from app.errors import StintError
from app.models import JobApplication, MasterResume, ResumeVersion
from app.schemas.api import (
    ATSTestRequest,
    CompileResponse,
    TailoringPreviewRequest,
    VersionCreate,
    VersionRead,
)
from app.schemas.ats import ATSReport
from app.schemas.diff import ResumeDiff, TailoringPreview, Violation
from app.schemas.resume import ResumeDocument
from app.services.ats import run_ats_test
from app.services.compiler import compile_and_record, pdf_name, sha256_file
from app.services.tailoring import check_tailoring, diff_resumes


class TailoringRejected(StintError):
    code = "tailoring_rejected"
    status_code = 422

    def __init__(self, violations: list[Violation]) -> None:
        super().__init__(
            "This version says something your resume doesn't.",
            {"violations": [v.model_dump() for v in violations]},
        )


router = APIRouter(prefix="/api/resumes", tags=["resume-versions"])


def _read(v: ResumeVersion, settings: Settings) -> VersionRead:
    pdf = v.compiled_pdf_path
    flags = (v.ats_score_json or {}).get("flags", [])
    return VersionRead(
        **v.model_dump(exclude={"compiled_pdf_path"}),
        compiled_pdf_path=str(settings.locate(pdf)) if pdf else None,
        diff_stats=(v.diff_summary or {}).get("stats"),
        has_ats_report=v.ats_score_json is not None,
        ats_passed=v.ats_score_json.get("passed") if v.ats_score_json else None,
        ats_problems=len({(f["code"], f["message"]) for f in flags if f["severity"] != "info"})
        if v.ats_score_json
        else None,
    )


def _get(session: Session, version_id: int) -> ResumeVersion:
    return get_or_404(session, ResumeVersion, version_id, "resume version")


def _compiled_pdf(version: ResumeVersion, settings: Settings) -> Path:
    if not version.compiled_pdf_path or not version.pdf_sha256:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This version has no PDF yet. Build it first.",
        )
    path = settings.locate(version.compiled_pdf_path)
    try:
        actual = sha256_file(path)
    except OSError as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"The PDF is missing from {path.parent}. Build it again."
        ) from exc
    if actual != version.pdf_sha256:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The PDF file was changed after Stint built it. Build it again.",
        )
    return path


def _master(session: Session, master_id: int) -> MasterResume:
    return get_or_404(session, MasterResume, master_id, "master resume")


def _preview(master: MasterResume, tailored: ResumeDocument | None) -> TailoringPreview:
    base = ResumeDocument.model_validate(master.structured_json)
    target = tailored or base
    violations = check_tailoring(base, target)
    return TailoringPreview(
        violations=violations, diff=None if violations else diff_resumes(base, target)
    )


@router.post("/preview-tailoring", response_model=TailoringPreview)
def preview_tailoring(body: TailoringPreviewRequest, session: SessionDep) -> TailoringPreview:
    """Dry run: check a proposed tailored resume against its master and show the diff."""
    return _preview(_master(session, body.master_id), body.tailored_json)


@router.post("/versions", response_model=VersionRead, status_code=status.HTTP_201_CREATED)
def create_version(body: VersionCreate, session: SessionDep, settings: SettingsDep) -> VersionRead:
    """Snapshot a version. Without ``tailored_json`` it is the master as-is; with it, the
    content must pass the tailoring guardrails or the request fails with every violation."""
    master = _master(session, body.master_id)
    if body.job_application_id is not None:
        get_or_404(session, JobApplication, body.job_application_id, "job application")
    preview = _preview(master, body.tailored_json)
    if preview.diff is None:
        raise TailoringRejected(preview.violations)
    version = ResumeVersion(
        master_id=body.master_id,
        job_application_id=body.job_application_id,
        tailored_json=(body.tailored_json or preview.diff.base).model_dump(mode="json"),
        diff_summary=preview.diff.model_dump(mode="json"),
    )
    session.add(version)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "The resume or the application was just deleted."
        ) from exc
    session.refresh(version)
    return _read(version, settings)


@router.get("/versions", response_model=list[VersionRead])
def list_versions(
    session: SessionDep,
    settings: SettingsDep,
    master_id: int | None = None,
    job_application_id: int | None = None,
) -> list[VersionRead]:
    query = select(ResumeVersion).order_by(col(ResumeVersion.created_at).desc())
    if master_id is not None:
        query = query.where(ResumeVersion.master_id == master_id)
    if job_application_id is not None:
        query = query.where(ResumeVersion.job_application_id == job_application_id)
    return [_read(v, settings) for v in session.exec(query).all()]


@router.get("/versions/{version_id}", response_model=VersionRead)
def get_version(version_id: int, session: SessionDep, settings: SettingsDep) -> VersionRead:
    return _read(_get(session, version_id), settings)


@router.get("/versions/{version_id}/diff", response_model=ResumeDiff)
def get_diff(version_id: int, session: SessionDep) -> ResumeDiff:
    """The version against the master exactly as it was when the version was made."""
    version = _get(session, version_id)
    if not version.diff_summary:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"version {version_id} has no diff")
    return ResumeDiff.model_validate(version.diff_summary)


@router.post("/{version_id}/compile", response_model=CompileResponse)
def compile_version(version_id: int, session: SessionDep, settings: SettingsDep) -> CompileResponse:
    """Compile with Typst. Deterministic: the same snapshot always yields the same sha256."""
    version = _get(session, version_id)
    result = compile_and_record(version, settings)
    session.add(version)
    try:
        session.commit()
    except StaleDataError as exc:  # deleted while Typst was running
        session.rollback()
        result.pdf_path.unlink(missing_ok=True)
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"resume version {version_id} not found"
        ) from exc
    return CompileResponse(
        version_id=version_id,
        pdf_sha256=result.sha256,
        page_count=result.page_count,
        duration_ms=result.duration_ms,
        pdf_url=f"/api/resumes/{version_id}/pdf",
    )


@router.get("/{version_id}/pdf", response_class=FileResponse)
def get_pdf(version_id: int, session: SessionDep, settings: SettingsDep) -> FileResponse:
    version = _get(session, version_id)
    path = _compiled_pdf(version, settings)
    application = (
        session.get(JobApplication, version.job_application_id)
        if version.job_application_id is not None
        else None
    )
    # inline so the web app can show it in a frame; the Download link adds its own attribute
    return FileResponse(
        path,
        media_type="application/pdf",
        filename=pdf_name(
            version.tailored_json["basics"]["name"], application.company if application else None
        ),
        content_disposition_type="inline",
        headers=PDF_HEADERS,
    )


@router.post("/{version_id}/ats-test", response_model=ATSReport)
def ats_test(
    version_id: int,
    session: SessionDep,
    settings: SettingsDep,
    body: ATSTestRequest | None = None,
) -> ATSReport:
    """Run the compiled PDF through pypdf, pdfplumber and pdftotext and report what each sees."""
    version = _get(session, version_id)
    pdf = _compiled_pdf(version, settings)

    jd_text = (body.jd_text or "").strip() or None if body else None
    jd_source = "request"
    if not jd_text and version.job_application_id is not None:
        application = session.get(JobApplication, version.job_application_id)
        if application is not None and application.archived_jd_markdown:
            jd_text, jd_source = application.archived_jd_markdown, "job_application"

    report = run_ats_test(
        pdf,
        ResumeDocument.model_validate(version.tailored_json),
        settings,
        jd_text=jd_text,
        jd_source=jd_source,
    )
    stored: dict[str, Any] = report.model_dump(mode="json")
    version.ats_score_json = stored
    session.add(version)
    try:
        session.commit()
    except StaleDataError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"resume version {version_id} not found"
        ) from exc
    return report


@router.get("/{version_id}/ats-report", response_model=ATSReport)
def get_ats_report(version_id: int, session: SessionDep) -> ATSReport:
    version = _get(session, version_id)
    if version.ats_score_json is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"no ATS report for version {version_id}")
    return ATSReport.model_validate(version.ats_score_json)
