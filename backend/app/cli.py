"""Small local CLI.

python -m app.cli seed [path] [--demo]   load a resume JSON as a Master Resume
python -m app.cli openapi                print the OpenAPI schema (used by web/ codegen)
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from pydantic import ValidationError
from sqlmodel import Session, select

from app.config import Settings, get_settings
from app.db import make_engine, run_migrations
from app.demo import (
    DEMO_JD,
    demo_applications,
    demo_emails,
    demo_history,
    demo_tailoring,
)
from app.models import (
    EmailEvent,
    EmailProvider,
    JobApplication,
    MasterResume,
    ResumeVersion,
    StatusEvent,
    utcnow,
)
from app.schemas.resume import ResumeDocument
from app.services.ats import run_ats_test
from app.services.compiler import compile_resume
from app.services.tailoring import check_tailoring, diff_resumes
from app.services.toolchain import ToolMissingError

DEFAULT_SEED = Path(__file__).resolve().parent.parent / "seed" / "seed_resume.json"


def seed(path: Path, name: str, *, demo: bool = False) -> int:
    try:
        doc = ResumeDocument.model_validate_json(path.read_text(encoding="utf-8"))
    except ValidationError as exc:
        # Pydantic's default error string can include personal contact details.
        print(f"{path.name} is not a valid resume.", file=sys.stderr)
        for error in exc.errors(include_input=False):
            field = ".".join(map(str, error["loc"])) or "document"
            print(f"  {field}: {error['msg']}", file=sys.stderr)
        return 1
    settings = get_settings()
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    with Session(make_engine(settings.resolved_database_url)) as session:
        if demo and session.exec(
            select(EmailEvent).where(EmailEvent.provider_message_id == "demo-1")
        ).first():
            print("demo data is already seeded in this database; skipping")
            return 0
        master = MasterResume(name=name, structured_json=doc.model_dump(mode="json"))
        session.add(master)
        session.commit()
        session.refresh(master)
        print(f"created master resume {master.id} ({name})")
        if demo:
            _seed_demo(session, master, doc, settings, is_default=path.resolve() == DEFAULT_SEED)
    return 0


def _seed_demo(
    session: Session,
    master: MasterResume,
    doc: ResumeDocument,
    settings: Settings,
    *,
    is_default: bool = True,
) -> None:
    applications = [JobApplication(**fields) for fields in demo_applications()]
    session.add_all(applications)
    session.commit()
    for a in applications:
        session.refresh(a)
    print(f"created {len(applications)} demo applications")

    by_company = {a.company: a.id for a in applications if a.id is not None}
    for fields in demo_emails(utcnow()):
        company = fields.pop("company")
        session.add(
            EmailEvent(
                provider=EmailProvider.GMAIL,
                job_application_id=by_company.get(company) if company else None,
                **fields,
            )
        )
    for fields in demo_history(utcnow()):
        session.add(StatusEvent(job_application_id=by_company[fields.pop("company")], **fields))
    session.commit()

    if is_default:
        tailored = ResumeDocument.model_validate(demo_tailoring(doc.model_dump(mode="json")))
        if violations := check_tailoring(doc, tailored):
            raise SystemExit(f"demo tailoring violates guardrails: {violations}")
    else:
        tailored = doc
    targets = [(applications[0], tailored, DEMO_JD), (applications[1], doc, None)]
    for application, content, jd in targets:
        assert master.id is not None
        version = ResumeVersion(
            master_id=master.id,
            job_application_id=application.id,
            tailored_json=content.model_dump(mode="json"),
            diff_summary=diff_resumes(doc, content).model_dump(mode="json"),
        )
        session.add(version)
        session.commit()
        session.refresh(version)
        try:
            result = compile_resume(
                content,
                settings.pdf_dir / f"version-{version.id}.pdf",
                settings,
                creation_timestamp=int(version.created_at.timestamp()),
            )
        except ToolMissingError as exc:
            print(f"version {version.id}: not compiled ({exc})")
            continue
        version.compiled_pdf_path = str(result.pdf_path)
        version.pdf_sha256 = result.sha256
        report = run_ats_test(
            result.pdf_path, content, settings, jd_text=jd, jd_source="job_application"
        )
        version.ats_score_json = report.model_dump(mode="json")
        session.add(version)
        session.commit()
        print(
            f"version {version.id} for {application.company}: compiled, ATS passed={report.passed}"
        )


def openapi() -> int:
    from app.main import create_app

    print(json.dumps(create_app().openapi(), indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    p_seed = sub.add_parser("seed", help="load a resume JSON file as a Master Resume")
    p_seed.add_argument("path", nargs="?", type=Path, default=DEFAULT_SEED)
    p_seed.add_argument("--name", default="Master")
    p_seed.add_argument("--demo", action="store_true", help="also add demo applications/versions")
    sub.add_parser("openapi", help="print the OpenAPI schema as JSON")
    args = parser.parse_args(argv)
    if args.command == "seed":
        return seed(args.path, args.name, demo=args.demo)
    if args.command == "openapi":
        return openapi()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
