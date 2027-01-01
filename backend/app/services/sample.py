"""Sample data for looking around Stint before adding your own: a made-up person's resume,
seven applications and two finished versions.

The rows carry a ``sample`` mark, so removing them leaves the user's own jobs and resumes alone.
"""

from __future__ import annotations

import threading
from pathlib import Path

from sqlalchemy import ColumnElement
from sqlmodel import Session, SQLModel, col, delete, func, select, update

from app.config import Settings
from app.demo import (
    DEMO_GITHUB,
    DEMO_JD,
    demo_applications,
    demo_emails,
    demo_history,
    demo_repos,
    demo_tailoring,
)
from app.errors import StintError
from app.models import (
    EmailEvent,
    EmailProvider,
    JobApplication,
    LibraryFile,
    MasterResume,
    ResumeVersion,
    StatusEvent,
    utcnow,
)
from app.schemas.api import SampleRead, WorkspaceRead
from app.schemas.resume import ResumeDocument
from app.services.ats import run_ats_test
from app.services.compiler import CompileError, compile_and_record
from app.services.github import Repo, forget_repos, save_sample_repos
from app.services.pipeline import erase_application_files, erase_applications
from app.services.tailoring import check_tailoring, diff_resumes
from app.services.toolchain import ToolMissingError

SAMPLE_RESUME = Path(__file__).resolve().parents[2] / "seed" / "seed_resume.json"


_LOADING = threading.Lock()


class WorkspaceNotEmpty(StintError):
    code = "workspace_not_empty"
    status_code = 409


def read_workspace(session: Session, settings: Settings) -> WorkspaceRead:
    def count(model: type[SQLModel]) -> int:
        return session.exec(select(func.count()).select_from(model)).one()

    sample = _read_sample(session)
    return WorkspaceRead(
        resumes=count(MasterResume),
        applications=count(JobApplication),
        versions=count(ResumeVersion),
        sample=sample is not None,
        sample_data=sample,
        data_dir=str(settings.data_dir),
    )


def _read_sample(session: Session) -> SampleRead | None:
    """Counted the way ``remove_sample`` removes them."""
    masters = select(MasterResume.id).where(col(MasterResume.sample))
    jobs = select(JobApplication.id).where(col(JobApplication.sample))
    from_sample = col(ResumeVersion.master_id).in_(masters)
    for_sample = col(ResumeVersion.job_application_id).in_(jobs)
    for_job = col(ResumeVersion.job_application_id).is_not(None)

    def count(model: type[SQLModel], *where: ColumnElement[bool]) -> int:
        return session.exec(select(func.count()).select_from(model).where(*where)).one()

    found = SampleRead(
        applications=count(JobApplication, col(JobApplication.sample).is_(True)),
        resumes=count(MasterResume, col(MasterResume.sample).is_(True)),
        versions=count(ResumeVersion, from_sample),
        versions_for_own_jobs=count(ResumeVersion, from_sample, for_job, ~for_sample),
        own_versions_unlinked=count(ResumeVersion, ~from_sample, for_sample),
    )
    return found if found.applications or found.resumes else None


def load_sample(session: Session, settings: Settings) -> None:
    """Only into an empty Stint, so made-up jobs never mix with real ones. One at a time, so
    pressing the button twice doesn't load it twice."""
    with _LOADING:
        now = read_workspace(session, settings)
        if now.resumes or now.applications:
            raise WorkspaceNotEmpty(
                "Sample data only goes into an empty Stint, and you already have data of your own."
            )
        doc = ResumeDocument.model_validate_json(SAMPLE_RESUME.read_text(encoding="utf-8"))
        content = doc.model_dump(mode="json")
        master = MasterResume(name="Sample resume", structured_json=content, sample=True)
        session.add(master)
        tailored = ResumeDocument.model_validate(demo_tailoring(content))
        add_sample_applications(session, settings, master, doc, tailored)


def add_sample_applications(
    session: Session,
    settings: Settings,
    master: MasterResume,
    doc: ResumeDocument,
    tailored: ResumeDocument,
) -> list[str]:
    """The applications, their history and emails, and a version for the first two. Everything
    is saved at once, and then the PDFs are built: one that fails can be built again from its
    page. Returns a line about each version."""
    if violations := check_tailoring(doc, tailored):
        raise RuntimeError(f"the sample version breaks the guardrails: {violations}")
    applications = [JobApplication(**fields, sample=True) for fields in demo_applications()]
    session.add_all(applications)
    session.flush()
    ids = {a.company: a.id for a in applications if a.id is not None}
    for fields in demo_emails(utcnow()):
        company = fields.pop("company")
        session.add(
            EmailEvent(
                provider=EmailProvider.GMAIL,
                job_application_id=ids[company] if company else None,
                **fields,
            )
        )
    for fields in demo_history(utcnow()):
        session.add(StatusEvent(job_application_id=ids[fields.pop("company")], **fields))
    assert master.id is not None
    made = [
        (
            company,
            content,
            jd,
            ResumeVersion(
                master_id=master.id,
                job_application_id=ids[company],
                tailored_json=content.model_dump(mode="json"),
                diff_summary=diff_resumes(doc, content).model_dump(mode="json"),
            ),
        )
        for company, content, jd in (
            ("Quayside Payments", tailored, DEMO_JD),
            ("Tallgrass Health", doc, None),
        )
    ]
    session.add_all([version for *_, version in made])
    session.commit()

    save_sample_repos(settings, DEMO_GITHUB, [Repo(**fields) for fields in demo_repos(utcnow())])

    lines: list[str] = []
    for company, content, jd, version in made:
        try:
            result = compile_and_record(version, settings)
        except (ToolMissingError, CompileError, OSError) as exc:
            lines.append(f"version {version.id}: not compiled ({exc})")
            continue
        report = run_ats_test(
            result.pdf_path, content, settings, jd_text=jd, jd_source="job_application"
        )
        version.ats_score_json = report.model_dump(mode="json")
        session.add(version)
        session.commit()
        lines.append(f"version {version.id} for {company}: compiled, ATS passed={report.passed}")
    return lines


def remove_sample(session: Session, settings: Settings) -> None:
    """Remove the sample and every version of its resume, also one made for a job of the user's own.
    Their jobs and resumes stay. A version of their own resume made for a sample job stays too, and
    only loses the link to that job."""
    masters = list(session.exec(select(MasterResume.id).where(col(MasterResume.sample))).all())
    applications = [
        a for a in session.exec(select(JobApplication.id).where(col(JobApplication.sample))) if a
    ]
    versions = [
        v
        for v in session.exec(
            select(ResumeVersion.id).where(col(ResumeVersion.master_id).in_(masters))
        )
        if v
    ]
    session.exec(
        update(LibraryFile)
        .where(col(LibraryFile.resume_version_id).in_(versions))
        .values(resume_version_id=None, match_reason=None)
    )
    session.exec(delete(ResumeVersion).where(col(ResumeVersion.id).in_(versions)))
    session.exec(
        update(ResumeVersion)
        .where(col(ResumeVersion.job_application_id).in_(applications))
        .values(job_application_id=None)
    )
    emails = [fields["provider_message_id"] for fields in demo_emails(utcnow())]
    session.exec(delete(EmailEvent).where(col(EmailEvent.provider_message_id).in_(emails)))
    erase_applications(session, applications)
    session.exec(delete(MasterResume).where(col(MasterResume.id).in_(masters)))
    session.commit()
    erase_application_files(settings, applications)
    forget_repos(settings, DEMO_GITHUB)
    for version_id in versions:
        (settings.pdf_dir / f"version-{version_id}.pdf").unlink(missing_ok=True)
