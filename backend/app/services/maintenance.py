"""Local data maintenance: online SQLite backup/restore and artifact integrity GC.

SQLite runs in WAL mode, so copying ``stint.db`` directly while Stint is running risks a torn
snapshot. ``create_backup`` uses SQLite's online backup API and bundles portable data artifacts
while excluding device keys, caches, and logs.
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import shutil
import sqlite3
import tarfile
import tempfile
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from sqlmodel import Session, select

from app.config import Settings
from app.models import JobSnapshot, LibraryFile, ResumeVersion
from app.services.ats import normalize
from app.services.compiler import sha256_file

BACKUP_DIRS = ("pdfs", "library", "snapshots", "briefs")
BACKUP_FILES = ("tailoring.json",)
SQLITE_HEADER = b"SQLite format 3\x00"


@dataclass
class BackupSummary:
    archive: Path
    file_count: int
    size_bytes: int


@dataclass
class RestoreSummary:
    data_dir: Path
    file_count: int


@dataclass
class IntegrityReport:
    checked: int = 0
    missing: list[str] = field(default_factory=list)
    corrupt: list[str] = field(default_factory=list)
    orphans: list[str] = field(default_factory=list)
    pruned: list[str] = field(default_factory=list)


def _sqlite_path(settings: Settings) -> Path | None:
    url = settings.resolved_database_url
    if not url.startswith("sqlite:///"):
        return None
    raw = url.removeprefix("sqlite:///")
    if raw == ":memory:":
        return None
    return Path(raw)


def _snapshot_sqlite(src: Path, dst: Path) -> None:
    # A connection's own context manager ends the transaction, not the connection.
    with (
        contextlib.closing(sqlite3.connect(src, timeout=15.0)) as source,
        contextlib.closing(sqlite3.connect(dst)) as target,
    ):
        source.backup(target)


def create_backup(settings: Settings, archive: Path) -> BackupSummary:
    """Create a portable ``.tar.gz`` backup of SQLite and user artifacts (no keys/logs/cache)."""
    db_path = _sqlite_path(settings)
    if db_path is None or not db_path.is_file():
        raise FileNotFoundError(f"No SQLite database found at {db_path or settings.data_dir}.")
    archive = archive.expanduser().resolve()
    archive.parent.mkdir(parents=True, exist_ok=True)

    count = 0
    with tempfile.TemporaryDirectory(prefix="stint-backup-") as tmp_str:
        tmp = Path(tmp_str)
        db_copy = tmp / "stint.db"
        _snapshot_sqlite(db_path, db_copy)

        fd, tmp_tar_name = tempfile.mkstemp(prefix=".backup-", suffix=".tar.gz", dir=archive.parent)
        os.close(fd)
        tmp_tar = Path(tmp_tar_name)
        try:
            with tarfile.open(tmp_tar, "w:gz") as tar:
                tar.add(db_copy, arcname="stint.db")
                count += 1
                for rel in BACKUP_FILES:
                    src = settings.data_dir / rel
                    if src.is_file() and not src.is_symlink():
                        tar.add(src, arcname=rel)
                        count += 1
                for folder_name in BACKUP_DIRS:
                    folder = settings.data_dir / folder_name
                    if not folder.is_dir() or folder.is_symlink():
                        continue
                    for root, dirs, files in folder.walk():
                        dirs[:] = [d for d in dirs if not (root / d).is_symlink()]
                        for name in sorted(files):
                            item = root / name
                            if item.is_symlink() or not item.is_file():
                                continue
                            rel_path = item.relative_to(settings.data_dir).as_posix()
                            tar.add(item, arcname=rel_path)
                            count += 1
            if hasattr(os, "chmod"):
                os.chmod(tmp_tar, 0o600)
            os.replace(tmp_tar, archive)
        except Exception:
            tmp_tar.unlink(missing_ok=True)
            raise
    return BackupSummary(archive=archive, file_count=count, size_bytes=archive.stat().st_size)


def _safe_member_path(name: str) -> Path:
    parts = Path(name).parts
    if not parts or parts[0].startswith("/") or ".." in parts:
        raise ValueError(f"Unsafe path in backup archive: {name!r}")
    top = parts[0]
    if top not in {"stint.db", *BACKUP_FILES, *BACKUP_DIRS}:
        raise ValueError(f"Unexpected entry in backup archive: {name!r}")
    # A file named like one of the folders, or a folder named like one of the files.
    if (len(parts) > 1) != (top in BACKUP_DIRS):
        raise ValueError(f"Unexpected entry in backup archive: {name!r}")
    return Path(*parts)


def _is_sqlite(path: Path) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as fh:
        return fh.read(len(SQLITE_HEADER)) == SQLITE_HEADER


def restore_backup(settings: Settings, archive: Path, *, force: bool = False) -> RestoreSummary:
    """Restore a ``.tar.gz`` backup created by ``create_backup`` into ``settings.data_dir``."""
    archive = archive.expanduser().resolve()
    if not archive.is_file():
        raise FileNotFoundError(f"Backup archive not found: {archive}")
    db_path = _sqlite_path(settings)
    if db_path is None:
        raise ValueError("Backup restore is only supported for file-backed SQLite databases.")
    if db_path.exists() and not force:
        raise FileExistsError(
            f"{db_path} already exists. Stop Stint and pass --force to overwrite it."
        )

    with tempfile.TemporaryDirectory(prefix="stint-restore-") as tmp_str:
        staging = Path(tmp_str)
        extracted: list[Path] = []
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar.getmembers():
                if not member.isfile():
                    if member.isdir():
                        continue
                    raise ValueError(f"Refusing non-regular entry in backup: {member.name!r}")
                rel = _safe_member_path(member.name)
                dest = staging / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                src_fh = tar.extractfile(member)
                if src_fh is None:
                    continue
                with src_fh, dest.open("wb") as out_fh:
                    shutil.copyfileobj(src_fh, out_fh)
                extracted.append(rel)

        staged_db = staging / "stint.db"
        if not _is_sqlite(staged_db):
            raise ValueError("Archive does not contain a valid SQLite database (stint.db).")

        # Remove SQLite WAL/SHM sidecars before swapping the database file.
        for suffix in ("-wal", "-shm"):
            Path(f"{db_path}{suffix}").unlink(missing_ok=True)

        if force:
            for folder_name in BACKUP_DIRS:
                target_dir = settings.data_dir / folder_name
                if target_dir.is_dir():
                    shutil.rmtree(target_dir)
            for file_name in BACKUP_FILES:
                (settings.data_dir / file_name).unlink(missing_ok=True)
        settings.ensure_dirs()

        for rel in extracted:
            src = staging / rel
            dst = db_path if rel == Path("stint.db") else settings.data_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)

    return RestoreSummary(data_dir=settings.data_dir, file_count=len(extracted))


def _sha256_text(path: Path) -> str:
    """The digest of a snapshot's text: taken from its normalized form, unlike the file's own."""
    return hashlib.sha256(normalize(path.read_text("utf-8", "replace")).encode()).hexdigest()


def audit_artifacts(
    session: Session, settings: Settings, *, prune: bool = False
) -> IntegrityReport:
    """Verify referenced files against disk & SHA-256 digests, and report/prune orphans."""
    report = IntegrityReport()
    referenced: set[Path] = set()

    def check_file(
        stored: str | None,
        expected_sha: str | None,
        label: str,
        digest: Callable[[Path], str] = sha256_file,
    ) -> None:
        if not stored:
            return
        report.checked += 1
        path = settings.locate(stored).resolve()
        referenced.add(path)
        if not path.is_file():
            report.missing.append(f"{label}: {stored}")
            return
        if expected_sha:
            try:
                actual = digest(path)
            except OSError:
                report.missing.append(f"{label}: {stored}")
                return
            if actual != expected_sha:
                report.corrupt.append(f"{label}: {stored}")

    for v in session.exec(select(ResumeVersion)).all():
        check_file(v.compiled_pdf_path, v.pdf_sha256, f"version {v.id}")
    for f in session.exec(select(LibraryFile)).all():
        check_file(f.stored_path, f.sha256, f"library file {f.id}")
    for s in session.exec(select(JobSnapshot)).all():
        check_file(s.html_path, None, f"snapshot {s.id} html")
        check_file(s.markdown_path, s.content_sha256, f"snapshot {s.id} text", _sha256_text)

    # Scan artifact directories for unreferenced files (briefs are cache and safe to prune).
    for folder_name in BACKUP_DIRS:
        folder = settings.data_dir / folder_name
        if not folder.is_dir():
            continue
        for root, _dirs, files in folder.walk():
            for name in sorted(files):
                candidate = (root / name).resolve()
                if candidate not in referenced:
                    rel = candidate.relative_to(settings.data_dir.resolve()).as_posix()
                    report.orphans.append(rel)
                    if prune:
                        candidate.unlink(missing_ok=True)
                        report.pruned.append(rel)
        if prune:
            # Clean empty subdirectories (e.g., snapshots/application-<deleted>).
            for sub in sorted(folder.rglob("*"), reverse=True):
                if sub.is_dir():
                    with contextlib.suppress(OSError):
                        sub.rmdir()

    return report
