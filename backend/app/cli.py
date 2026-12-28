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

from app.config import get_settings
from app.db import make_engine, run_migrations
from app.demo import demo_tailoring
from app.models import EmailEvent, MasterResume
from app.schemas.resume import ResumeDocument
from app.services.sample import SAMPLE_RESUME, add_sample_applications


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
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            if (
                demo
                and session.exec(
                    select(EmailEvent).where(EmailEvent.provider_message_id == "demo-1")
                ).first()
            ):
                print("demo data is already seeded in this database; skipping")
                return 0
            is_sample = path.resolve() == SAMPLE_RESUME
            master = MasterResume(
                name=name, structured_json=doc.model_dump(mode="json"), sample=demo and is_sample
            )
            session.add(master)
            session.commit()
            session.refresh(master)
            print(f"created master resume {master.id} ({name})")
            if demo:
                content = demo_tailoring(doc.model_dump(mode="json")) if is_sample else doc
                tailored = ResumeDocument.model_validate(content)
                for line in add_sample_applications(session, settings, master, doc, tailored):
                    print(line)
    finally:
        engine.dispose()
    return 0


def openapi() -> int:
    from app.main import create_app

    print(json.dumps(create_app().openapi(), indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    p_seed = sub.add_parser("seed", help="load a resume JSON file as a Master Resume")
    p_seed.add_argument("path", nargs="?", type=Path, default=SAMPLE_RESUME)
    p_seed.add_argument("--name", default="Sample resume")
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
