"""Watch ~/Resumes and ~/Job Applications and version every exported PDF.

A PDF is identified by its content hash. New content at a known path becomes the next
revision of that file; a copy of each distinct file is kept under the data dir by hash.
Files are linked to a resume version when the hash matches a compiled Stint PDF, otherwise
to an application whose company name appears in the file or folder name.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import tempfile
import threading
from collections.abc import Iterable
from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PdfReadError
from sqlalchemy import Engine
from sqlmodel import Session, func, select
from watchfiles import Change, awatch

from app.config import Settings
from app.models import ApplicationStatus, JobApplication, ResumeVersion
from app.models.library_file import LibraryFile
from app.services.compiler import sha256_file
from app.services.email.match import company_tokens

log = logging.getLogger("stint.watcher")
MAX_PDF_BYTES = 50_000_000
_INGEST_LOCK = threading.Lock()
_CLOSED_STATUSES = {ApplicationStatus.REJECTED, ApplicationStatus.GHOSTED}


def library_dir(settings: Settings) -> Path:
    return settings.data_dir / "library"


# A watched folder may contain app bundles or hidden folders (say, if you point it at
# ~/Applications); never descend into them, or every bundled help PDF would be "versioned".
_BUNDLE_SUFFIXES = (".app", ".framework", ".bundle", ".plugin", ".kext", ".pkg", ".photoslibrary")


def _relative(path: Path, root: Path | None) -> Path:
    """Relative to the watched folder, so nothing above it (your home folder, "Job
    Applications" itself) takes part in matching."""
    return path.relative_to(root) if root and path.is_relative_to(root) else path


def _is_pdf(path: Path, *, root: Path | None = None) -> bool:
    folders = _relative(path, root).parts[:-1]
    return (
        path.suffix.lower() == ".pdf"
        and not path.name.startswith((".", "~$"))
        and not any(
            f.lower().endswith(_BUNDLE_SUFFIXES) or (f.startswith(".") and f not in (".", ".."))
            for f in folders
        )
    )


def _page_count(path: Path) -> int | None:
    try:
        return len(PdfReader(path).pages)
    except (PdfReadError, OSError, ValueError):
        return None


def _match_application(
    path: Path, applications: Iterable[JobApplication], *, root: Path | None = None
) -> tuple[int, str] | None:
    haystack = " ".join(_relative(path, root).parts[-3:]).lower()
    words = set(re.findall(r"[a-z0-9]+", haystack))
    collapsed = re.sub(r"[^a-z0-9]", "", haystack)

    def named(app: JobApplication) -> bool:
        tokens = company_tokens(app.company)
        compact = "".join(tokens)
        run_together = len(compact) >= 4 and compact in collapsed
        return bool(tokens) and (words.issuperset(tokens) or run_together)

    # The longest name wins, then an application that is still open, then the latest one.
    best = max(
        filter(named, applications),
        key=lambda a: (
            len("".join(company_tokens(a.company))),
            a.status not in _CLOSED_STATUSES,
            a.updated_at,
        ),
        default=None,
    )
    if best is None:
        return None
    assert best.id is not None
    return best.id, f"file name mentions {best.company}"


def _watch_root_for(path: Path, settings: Settings) -> Path | None:
    resolved = path.resolve()
    for folder in settings.watch_dirs:
        with contextlib.suppress(OSError, ValueError):
            resolved.relative_to(folder.resolve())
            return folder.resolve()
    return None


def ingest(session: Session, settings: Settings, path: Path) -> LibraryFile | None:
    """Record ``path`` if its current content is new. Returns the new row, or None."""
    root = _watch_root_for(path, settings)
    if not _is_pdf(path, root=root):
        return None
    try:
        if not path.is_file():
            return None
        stat = path.stat()
    except OSError:
        return None
    if stat.st_size <= 0 or stat.st_size > MAX_PDF_BYTES:
        return None

    # Copy once to a temp file beside the content-addressed store, then verify and hash that
    # exact snapshot so a concurrent editor write can never poison library/{sha}.pdf.
    lib = library_dir(settings)
    lib.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".ingest-", suffix=".pdf", dir=lib)
    tmp = Path(tmp_name)
    try:
        try:
            with os.fdopen(fd, "wb") as out_fh, path.open("rb") as in_fh:
                copied = 0
                for chunk in iter(lambda: in_fh.read(1 << 16), b""):
                    copied += len(chunk)
                    if copied > MAX_PDF_BYTES:
                        return None
                    out_fh.write(chunk)
                out_fh.flush()
        except OSError:
            return None
        if copied == 0:
            return None
        with tmp.open("rb") as fh:
            if not fh.read(5).startswith(b"%PDF-"):
                return None

        sha = sha256_file(tmp)
        pages = _page_count(tmp)
        source = str(path.resolve())
        with _INGEST_LOCK:
            if session.exec(
                select(LibraryFile).where(
                    LibraryFile.source_path == source, LibraryFile.sha256 == sha
                )
            ).first():
                return None
            revision = (
                session.exec(
                    select(func.count())
                    .select_from(LibraryFile)
                    .where(LibraryFile.source_path == source)
                ).one()
                + 1
            )
            store = lib / f"{sha}.pdf"
            if not store.exists():
                os.replace(tmp, store)
            row = LibraryFile(
                source_path=source,
                sha256=sha,
                revision=revision,
                size_bytes=copied,
                page_count=pages,
                stored_path=str(store),
            )
            version = session.exec(
                select(ResumeVersion).where(ResumeVersion.pdf_sha256 == sha)
            ).first()
            if version is not None:
                row.resume_version_id = version.id
                row.job_application_id = version.job_application_id
                row.match_reason = f"identical to compiled version {version.id}"
            if row.job_application_id is None:
                found = _match_application(
                    path, session.exec(select(JobApplication)).all(), root=root
                )
                if found:
                    row.job_application_id = found[0]
                    if row.match_reason is None:
                        row.match_reason = found[1]
            session.add(row)
            session.commit()
            session.refresh(row)
            log.info("versioned %s (revision %d)", source, revision)
            return row
    finally:
        tmp.unlink(missing_ok=True)


def existing_dirs(settings: Settings) -> list[Path]:
    return [d for d in settings.watch_dirs if d.is_dir()]


def _pdfs(folder: Path) -> list[Path]:
    found: list[Path] = []
    resolved_root = folder.resolve()
    for root, dirs, files in folder.walk():  # prune bundles instead of walking into them
        dirs[:] = [
            d for d in dirs if not d.startswith(".") and not d.lower().endswith(_BUNDLE_SUFFIXES)
        ]
        found += [root / f for f in files if _is_pdf(root / f, root=resolved_root)]
    return sorted(found)


def scan(session: Session, settings: Settings) -> list[LibraryFile]:
    paths = [path for folder in existing_dirs(settings) for path in _pdfs(folder)]
    return [row for path in paths if (row := ingest(session, settings, path))]


async def watch_forever(engine: Engine, settings: Settings, stop: asyncio.Event) -> None:
    """Initial scan, then react to changes until ``stop`` is set."""
    from starlette.concurrency import run_in_threadpool

    def run_scan() -> None:
        with Session(engine) as session:
            scan(session, settings)

    def ingest_paths(paths: list[Path]) -> None:
        with Session(engine) as session:
            for p in paths:
                ingest(session, settings, p)

    try:
        await run_in_threadpool(run_scan)
    except Exception:
        log.exception("initial library scan failed")

    while not stop.is_set():
        folders = existing_dirs(settings)
        if not folders:
            # Keep waiting until one of the configured watch folders is created.
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=15.0)
            continue
        async for changes in awatch(*folders, stop_event=stop, debounce=800):
            paths = [Path(p) for kind, p in changes if kind != Change.deleted]
            if paths:
                try:
                    await run_in_threadpool(ingest_paths, paths)
                except Exception:
                    log.exception("failed to version %s", paths)
