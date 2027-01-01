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
import stat
import tempfile
import threading
from collections.abc import Iterable
from pathlib import Path

from pypdf import PdfReader
from sqlalchemy import Engine
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, func, select
from watchfiles import Change, awatch

from app.config import Settings
from app.models import ApplicationStatus, JobApplication, ResumeVersion
from app.models.library_file import LibraryFile
from app.services.compiler import sha256_file
from app.services.email.match import company_tokens
from app.services.threads import run_to_end

log = logging.getLogger("stint.watcher")
MAX_PDF_BYTES = 50_000_000
RECHECK_FOLDERS_S = 15.0
"""How often to look whether a watched folder was created or removed."""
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


def _read_pages(path: Path) -> tuple[bool, int | None]:
    """Whether this is a whole PDF, and its pages. A file that is still being written, or is
    damaged, isn't. One with a password is, but its pages can't be counted."""
    try:
        reader = PdfReader(path)
        if reader.is_encrypted and not reader.decrypt(""):
            return True, None
        pages = len(reader.pages)
    except Exception:  # pypdf raises many kinds of errors on damaged files
        return False, None
    return pages > 0, pages


def _name_words(text: str) -> list[str]:
    """The words of a file name. "QuaysidePayments-resume2.pdf" has three before "pdf"."""
    spaced = re.sub(r"(?i)resume", " resume ", text)
    return [w.lower() for w in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", spaced)]


def _run_together(words: list[str]) -> set[str]:
    """Every run of up to six neighbouring words written as one, so "Open AI" finds "OpenAI"
    while "metadata" still doesn't find "Meta"."""
    return {
        "".join(words[i:j])
        for i in range(len(words))
        for j in range(i + 1, min(i + 6, len(words)) + 1)
    }


def _match_application(
    path: Path, applications: Iterable[JobApplication], *, root: Path | None = None
) -> tuple[int, str] | None:
    haystack = " ".join(_relative(path, root).parts[-3:])
    words = set(re.findall(r"[a-z0-9]+", haystack.lower()))
    joined = _run_together(_name_words(haystack))

    def named(app: JobApplication) -> bool:
        tokens = company_tokens(app.company)
        compact = "".join(tokens)
        return bool(tokens) and (
            words.issuperset(tokens) or (len(compact) >= 4 and compact in joined)
        )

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


def _watch_root_for(resolved: Path, settings: Settings) -> Path | None:
    for folder in settings.watch_dirs:
        with contextlib.suppress(OSError, ValueError):
            root = folder.resolve()
            resolved.relative_to(root)
            return root
    return None


def _open_regular(path: Path) -> int | None:
    """A descriptor for a regular file of a sensible size. The checks are made on what was
    opened, so swapping the path for a link or a pipe in between gains nothing."""
    flags = os.O_RDONLY
    for name in ("O_NOFOLLOW", "O_NONBLOCK", "O_BINARY", "O_CLOEXEC"):
        flags |= getattr(os, name, 0)
    try:
        fd = os.open(path, flags)
    except OSError:
        return None
    try:
        info = os.fstat(fd)
    except OSError:
        os.close(fd)
        return None
    if stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_PDF_BYTES:
        return fd
    os.close(fd)
    return None


def ingest(session: Session, settings: Settings, path: Path) -> LibraryFile | None:
    """Record ``path`` if its current content is new. Returns the new row, or None.

    Only files that really are inside a watched folder count. A link could otherwise bring in
    any PDF on this computer, and from there onto a paired phone."""
    try:
        if path.is_symlink():
            return None
        resolved = path.resolve()
    except (OSError, RuntimeError):
        return None
    root = _watch_root_for(resolved, settings)
    if root is None or not _is_pdf(resolved, root=root):
        return None
    source_fd = _open_regular(resolved)
    if source_fd is None:
        return None

    # Copy once to a temp file beside the content-addressed store, then verify and hash that
    # exact snapshot so a concurrent editor write can never poison library/{sha}.pdf.
    lib = library_dir(settings)
    try:
        lib.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".ingest-", suffix=".pdf", dir=lib)
    except OSError:
        os.close(source_fd)
        raise
    tmp = Path(tmp_name)
    try:
        try:
            with os.fdopen(fd, "wb") as out_fh, os.fdopen(source_fd, "rb") as in_fh:
                copied = 0
                for chunk in iter(lambda: in_fh.read(1 << 16), b""):
                    copied += len(chunk)
                    if copied > MAX_PDF_BYTES:
                        return None
                    out_fh.write(chunk)
                out_fh.flush()
                os.fsync(out_fh.fileno())
        except OSError:
            return None
        if copied == 0:
            return None
        with tmp.open("rb") as fh:
            if not fh.read(5).startswith(b"%PDF-"):
                return None

        sha = sha256_file(tmp)
        whole, pages = _read_pages(tmp)
        if not whole:
            return None  # saving it again, or finishing the export, brings it back here
        source = str(resolved)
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
            is_new = not store.exists()
            row = LibraryFile(
                source_path=source,
                sha256=sha,
                revision=revision,
                size_bytes=copied,
                page_count=pages,
                stored_path=settings.portable(store),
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
                    resolved, session.exec(select(JobApplication)).all(), root=root
                )
                if found:
                    row.job_application_id = found[0]
                    if row.match_reason is None:
                        row.match_reason = found[1]
            session.add(row)
            try:
                if is_new:
                    os.replace(tmp, store)
                session.commit()
            except IntegrityError:
                session.rollback()
                # If its application or version was deleted meanwhile, keep the file unlinked.
                if (row.job_application_id is not None or row.resume_version_id is not None) and (
                    session.exec(
                        select(LibraryFile.id).where(
                            LibraryFile.source_path == source, LibraryFile.sha256 == sha
                        )
                    ).first()
                    is None
                ):
                    row = LibraryFile(
                        source_path=source,
                        sha256=sha,
                        revision=revision,
                        size_bytes=copied,
                        page_count=pages,
                        stored_path=settings.portable(store),
                    )
                    session.add(row)
                    try:
                        session.commit()
                        session.refresh(row)
                        log.info("versioned %s (revision %d)", source, revision)
                        return row
                    except IntegrityError:
                        session.rollback()
                if (
                    is_new
                    and session.exec(
                        select(LibraryFile.id).where(LibraryFile.sha256 == sha)
                    ).first()
                    is None
                ):
                    store.unlink(missing_ok=True)
                return None  # another copy of Stint was first
            except Exception:
                session.rollback()
                if (
                    is_new
                    and session.exec(
                        select(LibraryFile.id).where(LibraryFile.sha256 == sha)
                    ).first()
                    is None
                ):
                    store.unlink(missing_ok=True)
                raise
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
    for root, dirs, files in resolved_root.walk():  # prune bundles instead of walking into them
        dirs[:] = [
            d
            for d in dirs
            if not d.startswith(".")
            and not d.lower().endswith(_BUNDLE_SUFFIXES)
            and not (root / d).is_symlink()
        ]
        found += [
            root / f
            for f in files
            if not (root / f).is_symlink() and _is_pdf(root / f, root=resolved_root)
        ]
    return sorted(found)


def scan(session: Session, settings: Settings) -> list[LibraryFile]:
    paths = [path for folder in existing_dirs(settings) for path in _pdfs(folder)]
    return [row for path in paths if (row := ingest(session, settings, path))]


async def watch_forever(engine: Engine, settings: Settings, stop: asyncio.Event) -> None:
    """Initial scan, then react to changes until ``stop`` is set."""

    def run_scan() -> None:
        with Session(engine) as session:
            scan(session, settings)

    def ingest_paths(paths: list[Path]) -> None:
        with Session(engine) as session:
            for p in paths:
                ingest(session, settings, p)

    async def pause(seconds: float) -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=seconds)

    retry_in = 1.0
    while not stop.is_set():
        # Every round starts with a scan: it finds what a folder already holds when it is
        # created, and what was missed while watching had failed.
        try:
            await run_to_end(run_scan)
        except Exception:
            log.exception("library scan failed")
        folders = existing_dirs(settings)
        if not folders:
            await pause(RECHECK_FOLDERS_S)
            continue
        try:
            watching = awatch(
                *folders,
                stop_event=stop,
                debounce=800,
                rust_timeout=int(RECHECK_FOLDERS_S * 1000),
                yield_on_timeout=True,
            )
            async with contextlib.aclosing(watching):
                async for changes in watching:
                    retry_in = 1.0
                    paths = [Path(p) for kind, p in changes if kind != Change.deleted]
                    if paths:
                        try:
                            await run_to_end(ingest_paths, paths)
                        except Exception:
                            log.exception("failed to version %s", paths)
                    if existing_dirs(settings) != folders:
                        break
        except Exception:
            log.exception("watching the folders failed; trying again in %.0f s", retry_in)
            await pause(retry_in)
            retry_in = min(retry_in * 2, 300.0)
