"""Small local CLI.

python -m app.cli seed [path] [--demo]      load a resume JSON as a Master Resume
python -m app.cli openapi                   print the OpenAPI schema (used by web/ codegen)
python -m app.cli backup <archive.tar.gz>   online SQLite + artifact backup (no keys/logs)
python -m app.cli restore <archive.tar.gz>  restore a backup into STINT_DATA_DIR
python -m app.cli gc [--apply]              verify artifact hashes and report/prune orphans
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
from app.services.maintenance import audit_artifacts, create_backup, restore_backup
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


def backup(archive: Path) -> int:
    settings = get_settings()
    try:
        summary = create_backup(settings, archive)
    except (OSError, ValueError) as exc:
        print(f"backup failed: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {summary.archive} ({summary.file_count} files, {summary.size_bytes} bytes)")
    return 0


def restore(archive: Path, *, force: bool = False) -> int:
    settings = get_settings()
    try:
        summary = restore_backup(settings, archive, force=force)
    except (OSError, ValueError) as exc:
        print(f"restore failed: {exc}", file=sys.stderr)
        return 1
    print(f"restored {summary.file_count} files into {summary.data_dir}")
    return 0


def gc(*, apply: bool = False) -> int:
    settings = get_settings()
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            report = audit_artifacts(session, settings, prune=apply)
    finally:
        engine.dispose()
    print(
        f"checked {report.checked} referenced files: "
        f"{len(report.missing)} missing, {len(report.corrupt)} corrupt, "
        f"{len(report.orphans)} unreferenced"
    )
    for item in report.missing:
        print(f"  missing: {item}")
    for item in report.corrupt:
        print(f"  corrupt: {item}")
    if apply:
        print(f"pruned {len(report.pruned)} unreferenced files")
    elif report.orphans:
        print("run with --apply to remove unreferenced files")
    return 1 if (report.missing or report.corrupt) else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    p_seed = sub.add_parser("seed", help="load a resume JSON file as a Master Resume")
    p_seed.add_argument("path", nargs="?", type=Path, default=SAMPLE_RESUME)
    p_seed.add_argument("--name", default="Sample resume")
    p_seed.add_argument("--demo", action="store_true", help="also add demo applications/versions")
    sub.add_parser("openapi", help="print the OpenAPI schema as JSON")
    p_backup = sub.add_parser("backup", help="save an online SQLite + artifacts backup (.tar.gz)")
    p_backup.add_argument("archive", type=Path)
    p_restore = sub.add_parser("restore", help="restore a backup archive into STINT_DATA_DIR")
    p_restore.add_argument("archive", type=Path)
    p_restore.add_argument("--force", action="store_true", help="overwrite existing data")
    p_gc = sub.add_parser("gc", help="check artifact SHA-256 hashes and find unreferenced files")
    p_gc.add_argument("--apply", action="store_true", help="delete unreferenced artifact files")
    args = parser.parse_args(argv)
    if args.command == "seed":
        return seed(args.path, args.name, demo=args.demo)
    if args.command == "openapi":
        return openapi()
    if args.command == "backup":
        return backup(args.archive)
    if args.command == "restore":
        return restore(args.archive, force=args.force)
    if args.command == "gc":
        return gc(apply=args.apply)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
