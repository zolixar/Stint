"""Regression tests for follow-up fixes, edge cases, and backup/GC maintenance."""

from __future__ import annotations

import io
import json
import sqlite3
import tarfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError
from sqlmodel import Session, select

from app.api.email import run_sync
from app.config import Settings
from app.db import make_engine, run_migrations
from app.mobile_app import create_mobile_app
from app.models import (
    ApplicationStatus,
    JobApplication,
    JobSnapshot,
    MasterResume,
    MobileDevice,
    ResumeVersion,
    utcnow,
)
from app.services.email.providers import Mailbox, MailError
from app.services.email.sync import OtherMail
from app.services.email.tokens import MemoryTokenStore
from app.services.github import Repo, match_repos
from app.services.maintenance import audit_artifacts, create_backup, restore_backup
from app.services.mobile import Pairings, hash_secret
from app.services.mobile_sync import applications_for_phone
from app.services.snapshot import Extracted, Fetched, store
from app.services.tailoring import check_edit
from app.services.watcher import _pdfs, ingest, scan

MINIMAL_PDF = (
    b"%PDF-1.4\n1 0 obj<<>>endobj\n2 0 obj<< /Type /Catalog /Pages 3 0 R >>endobj\n"
    b"3 0 obj<< /Type /Pages /Kids [4 0 R] /Count 1 >>endobj\n"
    b"4 0 obj<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 200] >>endobj\n"
    b"xref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000028 00000 n \n"
    b"0000000077 00000 n \n0000000134 00000 n \n"
    b"trailer<< /Size 5 /Root 2 0 R >>\nstartxref\n204\n%%EOF\n"
)


def test_quantity_catches_spaced_times_double_space_percent_and_units() -> None:
    for before, after in (
        ("Built API serving 300 requests.", "Built API serving 300 × faster."),
        ("Built API serving 300 requests.", "Built API serving 300  % faster."),
        ("Processed 5 items per run.", "Processed 5  TB per run."),
    ):
        violations = check_edit(before, after, "exp.1.1")
        assert any(v.code == "new_number" for v in violations), (before, after, violations)


def test_watcher_symlinked_root_and_cross_process_race(tmp_path: Path) -> None:
    real_dir = tmp_path / ".hidden_parent" / "resumes"
    real_dir.mkdir(parents=True)
    pdf = real_dir / "resume.pdf"
    pdf.write_bytes(MINIMAL_PDF)
    outside = tmp_path / "secret.pdf"
    outside.write_bytes(MINIMAL_PDF)
    (real_dir / "link.pdf").symlink_to(outside)

    # Watch dir itself is a symlink (mirrors macOS /var -> /private/var)
    link_root = tmp_path / "watched"
    link_root.symlink_to(real_dir)

    found = _pdfs(link_root)
    assert [p.name for p in found] == ["resume.pdf"]

    settings = Settings(data_dir=tmp_path / "data", watch_dirs=[link_root])
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            rows = scan(session, settings)
            assert len(rows) == 1
            store_path = settings.locate(rows[0].stored_path)
            assert store_path.is_file()

            # Simulate a concurrent second process seeing is_new=True and hitting IntegrityError
            orig_exists = Path.exists

            def fake_exists(self: Path) -> bool:
                if self == store_path:
                    return False
                return orig_exists(self)

            with (
                patch.object(Path, "exists", fake_exists),
                patch.object(Session, "commit", side_effect=IntegrityError("dup", {}, Exception())),
            ):
                # Must not unlink the committed winning file
                assert ingest(session, settings, pdf) is None
            assert store_path.is_file()
    finally:
        engine.dispose()


def test_phone_host_validation_chunked_413_and_stale_data(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data", mobile_host="0.0.0.0")
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        token = "secret-phone-token"
        with Session(engine) as session:
            device = MobileDevice(name="iPhone", token_sha256=hash_secret(token))
            app_row = JobApplication(company="Acme", role="Backend", status=ApplicationStatus.APPLIED)
            session.add(device)
            session.add(app_row)
            session.commit()
            app_id = app_row.id
            assert app_id is not None

        mobile_app = create_mobile_app(engine, Pairings(), settings)
        tc = TestClient(mobile_app, raise_server_exceptions=False)
        auth = {"Authorization": f"Bearer {token}"}

        # Malformed bracket hosts and bare .local rejected
        for bad_host in ("[localhost]evil.com", "[127.0.0.1]evil.com", ".local", "[::1"):
            res = tc.get("/mobile/v1/sync", headers={**auth, "Host": bad_host})
            assert res.status_code == 403, bad_host

        # Valid IPv6 bracket host accepted
        res = tc.get("/mobile/v1/sync", headers={**auth, "Host": "[::1]:8010"})
        assert res.status_code == 200

        # Chunked body > 64 KB returns uniform ErrorBody 413
        def chunks() -> Any:
            yield b'{"code":"a","device_name":"'
            yield b"x" * (70 * 1024)
            yield b'"}'

        res = tc.post(
            "/mobile/v1/pair",
            content=chunks(),
            headers={"Host": "127.0.0.1:8010", "Content-Type": "application/json"},
        )
        assert res.status_code == 413
        assert res.json()["error"] == "too_large"

        # Reset last_seen_at so sync attempts to write and triggers StaleDataError
        with Session(engine) as session:
            d = session.exec(select(MobileDevice)).first()
            assert d is not None
            d.last_seen_at = None
            session.add(d)
            session.commit()

        # StaleDataError on sync -> 401; on update -> 404; on unpair -> 204
        with patch.object(Session, "commit", side_effect=StaleDataError("gone")):
            sync_res = tc.get("/mobile/v1/sync", headers={**auth, "Host": "127.0.0.1:8010"})
            assert sync_res.status_code == 401

            upd_res = tc.patch(
                f"/mobile/v1/applications/{app_id}",
                json={
                    "changed_at": datetime.now(UTC).isoformat(),
                    "status": "Interview",
                    "expected_status": "Applied",
                },
                headers={**auth, "Host": "127.0.0.1:8010"},
            )
            assert upd_res.status_code == 404

            unpair_res = tc.delete("/mobile/v1/device", headers={**auth, "Host": "127.0.0.1:8010"})
            assert unpair_res.status_code == 204
    finally:
        engine.dispose()


def test_mobile_brief_keeps_notes_without_keywords_and_includes_evidences(
    tmp_path: Path, seed_json: dict[str, Any]
) -> None:
    settings = Settings(data_dir=tmp_path / "data")
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            master = MasterResume(name="Master", structured_json=seed_json)
            session.add(master)
            session.flush()
            assert master.id is not None
            # Interview app whose JD has no lexicon keywords, but still has brief notes
            app_no_kw = JobApplication(
                company="PlainCo",
                role="Generalist",
                status=ApplicationStatus.INTERVIEW,
                archived_jd_markdown="Help our team ship reliable features for customers.",
            )
            # Interview app with Python keyword matching multiple resume bullets
            app_py = JobApplication(
                company="PyCo",
                role="Backend",
                status=ApplicationStatus.INTERVIEW,
                archived_jd_markdown="Strong Python and PostgreSQL experience required.",
            )
            session.add(app_no_kw)
            session.add(app_py)
            session.commit()

            rows = {a.company: a for a in applications_for_phone(session, settings)}
            assert rows["PlainCo"].brief is not None
            assert rows["PlainCo"].brief.notes
            assert rows["PyCo"].brief is not None
            py_point = next(p for p in rows["PyCo"].brief.points if p.keyword == "Python")
            assert len(py_point.evidences) >= 2
            assert py_point.evidence == py_point.evidences[0]
    finally:
        engine.dispose()


def test_brief_pdf_304_skips_compilation(client: TestClient, seed_json: dict[str, Any]) -> None:
    client.post("/api/master-resumes", json={"name": "M", "structured_json": seed_json})
    app_id = client.post(
        "/api/applications",
        json={"company": "Acme", "role": "SWE", "archived_jd_markdown": "Python and SQL."},
    ).json()["id"]

    with patch("app.api.brief.compile_typst") as compile_mock:
        def write_dummy(_data: Any, out: Path, *_args: Any, **_kwargs: Any) -> None:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(MINIMAL_PDF)

        compile_mock.side_effect = write_dummy
        first = client.get(f"/api/applications/{app_id}/brief.pdf")
        assert first.status_code == 200
        etag = first.headers["etag"]
        assert compile_mock.call_count == 1

        # Even if cache is cleared, a matching If-None-Match short-circuits before compiling
        second = client.get(
            f"/api/applications/{app_id}/brief.pdf", headers={"If-None-Match": etag}
        )
        assert second.status_code == 304
        assert compile_mock.call_count == 1


def test_github_canonical_postgresql_and_k8s_matching() -> None:
    repo = Repo(
        name="pg-migrator",
        full_name="dev/pg-migrator",
        url="https://github.com/dev/pg-migrator",
        description="Schema migration tool for postgres clusters on k8s.",
        topics=["k8s"],
        language="PLpgSQL",
        stars=12,
        pushed_at=datetime.now(UTC).isoformat(),
        fork=False,
        archived=False,
        languages={"PLpgSQL": 9000, "Python": 1000},
    )
    matches = match_repos([repo], ["PostgreSQL", "Kubernetes"])
    assert len(matches) == 1
    assert set(matches[0].matched) == {"PostgreSQL", "Kubernetes"}
    assert any("PLpgSQL" in r for r in matches[0].reasons)


def test_email_truncated_sync_preserves_cursor_and_bad_outlook_value(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data")
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    store = MemoryTokenStore()
    old_cursor = (datetime.now(UTC) - timedelta(days=2)).isoformat()
    store.save(
        "gmail",
        {
            "refresh_token": "r",
            "access_token": "a",
            "expires_at": datetime.now(UTC).timestamp() + 3600,
            "account": "me@example.com",
            "last_sync_at": old_cursor,
        },
    )

    def gmail_truncated(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/messages"):
            return httpx.Response(200, json={"messages": [], "nextPageToken": "more"})
        return httpx.Response(404)

    try:
        with Session(engine) as session:
            reports = run_sync(
                session,
                settings,
                store,
                only="gmail",
                transport=httpx.MockTransport(gmail_truncated),
            )
            assert reports[0].error is None
            # Truncated sync must NOT advance last_sync_at
            saved = store.load("gmail")
            assert saved is not None and saved["last_sync_at"] == old_cursor
    finally:
        engine.dispose()

    # Non-iterable Outlook "value" raises MailError instead of TypeError
    bad_outlook = Mailbox(
        "outlook",
        settings,
        store,
        httpx.MockTransport(lambda _r: httpx.Response(200, json={"value": 123})),
        {
            "refresh_token": "r",
            "access_token": "a",
            "expires_at": datetime.now(UTC).timestamp() + 3600,
        },
    )
    with pytest.raises(MailError, match="can't read"):
        list(bad_outlook.messages(datetime.now(UTC) - timedelta(days=1)))

    # OtherMail hash changes if ASSESSMENT_DOMAINS changes
    h1 = OtherMail(tmp_path, "gmail")._rules
    with patch("app.services.email.sync.ASSESSMENT_DOMAINS", ("example-assess.com",)):
        h2 = OtherMail(tmp_path, "gmail")._rules
    assert h1 != h2


def test_backup_restore_and_artifact_gc(tmp_path: Path, seed_json: dict[str, Any]) -> None:
    src_dir = tmp_path / "src_data"
    settings = Settings(data_dir=src_dir)
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            master = MasterResume(name="Master", structured_json=seed_json)
            session.add(master)
            session.flush()
            assert master.id is not None

            pdf_file = settings.pdf_dir / "version-1.pdf"
            pdf_file.write_bytes(MINIMAL_PDF)
            from app.services.compiler import sha256_file

            sha = sha256_file(pdf_file)
            ver = ResumeVersion(
                master_id=master.id,
                tailored_json=seed_json,
                compiled_pdf_path=settings.portable(pdf_file),
                pdf_sha256=sha,
            )
            session.add(ver)
            session.commit()

            # Create an orphan file and a private mobile key (which must NOT be backed up)
            orphan = settings.pdf_dir / "orphan.pdf"
            orphan.write_bytes(b"%PDF-1.4 orphan")
            settings.mobile_dir.mkdir(parents=True, exist_ok=True)
            (settings.mobile_dir / "key.pem").write_text("SECRET KEY")
            (settings.data_dir / "tailoring.json").write_text(json.dumps({"provider": "keywords"}))

            # Dry-run GC spots orphan without deleting it
            dry = audit_artifacts(session, settings, prune=False)
            assert dry.checked == 1
            assert not dry.missing and not dry.corrupt
            assert "pdfs/orphan.pdf" in dry.orphans
            assert orphan.is_file()

            # Prune GC deletes orphan and keeps referenced PDF
            pruned = audit_artifacts(session, settings, prune=True)
            assert "pdfs/orphan.pdf" in pruned.pruned
            assert not orphan.exists()
            assert pdf_file.is_file()

            # Online backup excludes mobile/key.pem and includes stint.db + pdfs + tailoring.json
            archive = tmp_path / "stint-backup.tar.gz"
            summary = create_backup(settings, archive)
            assert summary.file_count == 3
            with tarfile.open(archive, "r:gz") as tar:
                names = set(tar.getnames())
                assert {"stint.db", "tailoring.json", "pdfs/version-1.pdf"} == names
    finally:
        engine.dispose()

    # Restore into a fresh directory and verify integrity
    dst_settings = Settings(data_dir=tmp_path / "dst_data")
    restored = restore_backup(dst_settings, tmp_path / "stint-backup.tar.gz")
    assert restored.file_count == 3
    assert (dst_settings.data_dir / "pdfs" / "version-1.pdf").read_bytes() == MINIMAL_PDF

    # Refuse overwrite without force
    with pytest.raises(FileExistsError):
        restore_backup(dst_settings, tmp_path / "stint-backup.tar.gz", force=False)

    # Refuse archive with path traversal
    evil_tar = tmp_path / "evil.tar.gz"
    with tarfile.open(evil_tar, "w:gz") as tar:
        info = tarfile.TarInfo(name="../escape.txt")
        payload = b"bad"
        info.size = len(payload)
        tar.addfile(info, io.BytesIO(payload))
    with pytest.raises(ValueError, match="Unsafe path"):
        restore_backup(Settings(data_dir=tmp_path / "evil_dst"), evil_tar)


def test_gc_reads_snapshot_text_the_way_it_was_hashed(tmp_path: Path) -> None:
    """The digest of a snapshot is of its normalized text, so capitals and lines aren't damage."""
    settings = Settings(data_dir=tmp_path)
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            row = JobApplication(company="Acme", role="Backend")
            session.add(row)
            session.commit()
            assert row.id is not None
            url = "https://jobs.example/1"
            extracted = Extracted("Backend", "# Backend Engineer\n\nYou know Python.\n", None, None)
            digest, html, text = store(
                settings, row.id, Fetched(url, url, 200, "<h1>Hi</h1>"), extracted, utcnow()
            )
            assert text is not None
            session.add(
                JobSnapshot(
                    job_application_id=row.id,
                    url=url,
                    final_url=url,
                    http_status=200,
                    content_sha256=digest,
                    html_path=settings.portable(html),
                    markdown_path=settings.portable(text),
                )
            )
            session.commit()
            fine = audit_artifacts(session, settings)
            assert (fine.checked, fine.missing, fine.corrupt) == (2, [], [])
            text.write_text("Something else")
            assert len(audit_artifacts(session, settings).corrupt) == 1
    finally:
        engine.dispose()


def _archive(path: Path, files: dict[str, bytes]) -> Path:
    with tarfile.open(path, "w:gz") as tar:
        for name, payload in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            tar.addfile(info, io.BytesIO(payload))
    return path


def test_restore_replaces_everything_and_refuses_odd_entries(tmp_path: Path) -> None:
    database = b"SQLite format 3\x00" + b"\x00" * 84
    for name in ("stint.db/x", "tailoring.json/x", "pdfs"):
        odd = _archive(tmp_path / "odd.tar.gz", {"stint.db": database, name: b"x"})
        with pytest.raises(ValueError, match="Unexpected entry"):
            restore_backup(Settings(data_dir=tmp_path / "odd"), odd)
    with pytest.raises(ValueError, match="valid SQLite"):
        short = _archive(tmp_path / "short.tar.gz", {"stint.db": b"SQLite"})
        restore_backup(Settings(data_dir=tmp_path / "short"), short)

    settings = Settings(data_dir=tmp_path / "data")
    settings.ensure_dirs()
    (settings.data_dir / "stint.db").write_bytes(b"old")
    (settings.data_dir / "tailoring.json").write_text("{}")
    (settings.pdf_dir / "old.pdf").write_bytes(MINIMAL_PDF)
    archive = _archive(tmp_path / "new.tar.gz", {"stint.db": database})
    restore_backup(settings, archive, force=True)
    assert (settings.data_dir / "stint.db").read_bytes() == database
    assert not (settings.data_dir / "tailoring.json").exists()
    assert settings.pdf_dir.is_dir() and not list(settings.pdf_dir.iterdir())


def test_a_backup_leaves_no_connection_open(tmp_path: Path) -> None:
    opened: list[sqlite3.Connection] = []
    connect = sqlite3.connect

    def watched(*args: Any, **kwargs: Any) -> sqlite3.Connection:
        opened.append(connect(*args, **kwargs))
        return opened[-1]

    settings = Settings(data_dir=tmp_path / "data")
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    with patch("app.services.maintenance.sqlite3.connect", watched):
        create_backup(settings, tmp_path / "backup.tar.gz")
    assert len(opened) == 2
    for connection in opened:
        with pytest.raises(sqlite3.ProgrammingError):
            connection.execute("select 1")


def test_a_pdf_is_kept_when_its_version_is_deleted_meanwhile(
    tmp_path: Path, seed_json: dict[str, Any]
) -> None:
    from app.services.compiler import sha256_file

    watched = tmp_path / "resumes"
    watched.mkdir()
    pdf = watched / "resume.pdf"
    pdf.write_bytes(MINIMAL_PDF)
    settings = Settings(data_dir=tmp_path / "data", watch_dirs=[watched])
    settings.ensure_dirs()
    run_migrations(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    try:
        with Session(engine) as session:
            master = MasterResume(name="Master", structured_json=seed_json)
            session.add(master)
            session.flush()
            assert master.id is not None
            version = ResumeVersion(
                master_id=master.id, tailored_json=seed_json, pdf_sha256=sha256_file(pdf)
            )
            session.add(version)
            session.commit()
            commit, calls = Session.commit, 0

            def first_fails(self: Session) -> None:
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise IntegrityError("FOREIGN KEY", {}, Exception())
                commit(self)

            with patch.object(Session, "commit", first_fails):
                row = ingest(session, settings, pdf)
            assert row is not None and row.resume_version_id is None
            assert settings.locate(row.stored_path).is_file()
    finally:
        engine.dispose()
