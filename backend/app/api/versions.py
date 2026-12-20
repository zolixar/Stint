"""Resume versions: immutable content snapshots that get compiled and ATS-tested."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse
from sqlmodel import col, select

from app.api.deps import SessionDep, SettingsDep
from app.models import JobApplication, MasterResume, ResumeVersion
from app.schemas.api import (
    ATSTestRequest,
    CompileResponse,
    TailoringPreviewRequest,
    VersionCreate,
    VersionRead,
)
from app.schemas.ats import ATSReport
from app.schemas.diff import DiffStats, ResumeDiff, TailoringPreview
from app.schemas.resume import ResumeDocument
from app.services.ats import run_ats_test
from app.services.compiler import compile_resume, sha256_file
from app.services.tailoring import check_tailoring, diff_resumes


class TailoringRejected(Exception):
    def __init__(self, preview: TailoringPreview) -> None:
        self.preview = preview
        super().__init__(f"{len(preview.violations)} tailoring violation(s)")


router = APIRouter(prefix="/api/resumes", tags=["resume-versions"])


def _read(v: ResumeVersion) -> VersionRead:
    assert v.id is not None
    raw_stats = v.diff_summary.get("stats") if isinstance(v.diff_summary, dict) else None
    return VersionRead(
        id=v.id,
        master_id=v.master_id,
        job_application_id=v.job_application_id,
        tailored_json=v.tailored_json,
        diff_stats=DiffStats.model_validate(raw_stats) if raw_stats is not None else None,
        compiled_pdf_path=v.compiled_pdf_path,
        pdf_sha256=v.pdf_sha256,
        has_ats_report=v.ats_score_json is not None,
        ats_passed=v.ats_score_json.get("passed") if v.ats_score_json else None,
        created_at=v.created_at,
    )


def _get(session: SessionDep, version_id: int) -> ResumeVersion:
    version = session.get(ResumeVersion, version_id)
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"resume version {version_id} not found")
    return version


def _epoch(dt: datetime) -> int:
    return int((dt if dt.tzinfo else dt.replace(tzinfo=UTC)).timestamp())


def _compiled_pdf(version: ResumeVersion) -> Path:
    if not version.compiled_pdf_path or not version.pdf_sha256:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"version {version.id} has not been compiled; POST /api/resumes/{version.id}/compile",
        )
    path = Path(version.compiled_pdf_path)
    try:
        actual = sha256_file(path)
    except OSError as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"compiled PDF is missing on disk ({path}); recompile it"
        ) from exc
    if actual != version.pdf_sha256:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "the PDF on disk no longer matches the compiled snapshot (sha256 mismatch); "
            "recompile it",
        )
    return path


def _master(session: SessionDep, master_id: int) -> MasterResume:
    master = session.get(MasterResume, master_id)
    if master is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"master resume {master_id} not found")
    return master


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
def create_version(body: VersionCreate, session: SessionDep) -> VersionRead:
    """Snapshot a version. Without ``tailored_json`` it is the master as-is; with it, the
    content must pass the tailoring guardrails or the request fails with every violation."""
    master = _master(session, body.master_id)
    if (
        body.job_application_id is not None
        and session.get(JobApplication, body.job_application_id) is None
    ):
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"job application {body.job_application_id} not found"
        )
    preview = _preview(master, body.tailored_json)
    if preview.diff is None:
        raise TailoringRejected(preview)
    version = ResumeVersion(
        master_id=body.master_id,
        job_application_id=body.job_application_id,
        tailored_json=(body.tailored_json or preview.diff.base).model_dump(mode="json"),
        diff_summary=preview.diff.model_dump(mode="json"),
    )
    session.add(version)
    session.commit()
    session.refresh(version)
    return _read(version)


@router.get("/versions", response_model=list[VersionRead])
def list_versions(
    session: SessionDep, master_id: int | None = None, job_application_id: int | None = None
) -> list[VersionRead]:
    query = select(ResumeVersion).order_by(col(ResumeVersion.created_at).desc())
    if master_id is not None:
        query = query.where(ResumeVersion.master_id == master_id)
    if job_application_id is not None:
        query = query.where(ResumeVersion.job_application_id == job_application_id)
    return [_read(v) for v in session.exec(query).all()]


@router.get("/versions/{version_id}", response_model=VersionRead)
def get_version(version_id: int, session: SessionDep) -> VersionRead:
    return _read(_get(session, version_id))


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
    resume = ResumeDocument.model_validate(version.tailored_json)
    result = compile_resume(
        resume,
        settings.pdf_dir / f"version-{version_id}.pdf",
        settings,
        creation_timestamp=_epoch(version.created_at),
    )
    previous_sha = version.pdf_sha256
    version.compiled_pdf_path = str(result.pdf_path)
    version.pdf_sha256 = result.sha256
    # Deterministic recompile with identical bytes keeps the existing ATS report valid.
    if result.sha256 != previous_sha:
        version.ats_score_json = None
    session.add(version)
    session.commit()
    return CompileResponse(
        version_id=version_id,
        pdf_sha256=result.sha256,
        page_count=result.page_count,
        duration_ms=result.duration_ms,
        pdf_url=f"/api/resumes/{version_id}/pdf",
    )


@router.get("/{version_id}/pdf", response_class=FileResponse)
def get_pdf(version_id: int, session: SessionDep) -> FileResponse:
    path = _compiled_pdf(_get(session, version_id))
    # inline so the web app can show it in a frame; the Download link adds its own attribute
    return FileResponse(
        path,
        media_type="application/pdf",
        filename=f"resume-v{version_id}.pdf",
        content_disposition_type="inline",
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
    pdf = _compiled_pdf(version)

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
    session.commit()
    return report


@router.get("/{version_id}/ats-report", response_model=ATSReport)
def get_ats_report(version_id: int, session: SessionDep) -> ATSReport:
    version = _get(session, version_id)
    if version.ats_score_json is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"no ATS report for version {version_id}")
    return ATSReport.model_validate(version.ats_score_json)
