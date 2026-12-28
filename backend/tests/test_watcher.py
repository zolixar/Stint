from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from sqlmodel import Session

from app.config import Settings
from app.main import create_app
from app.models import JobApplication
from app.services import watcher
from app.services.email.tokens import MemoryTokenStore
from app.services.watcher import _match_application, ingest
from tests.conftest import local_client, requires_typst


def make_pdf(path: Path, pages: int = 1) -> Path:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=612, height=792)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("wb") as fh:
        writer.write(fh)
    return path


def test_new_content_at_the_same_path_becomes_a_new_revision(
    client: TestClient, tmp_path: Path
) -> None:
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [tmp_path / "Resumes"]
    pdf = make_pdf(tmp_path / "Resumes" / "resume.pdf")
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        first = ingest(session, settings, pdf)
        assert first is not None and first.revision == 1 and first.page_count == 1
        assert ingest(session, settings, pdf) is None  # unchanged: nothing recorded
        make_pdf(pdf, pages=2)  # re-exported over the same name
        second = ingest(session, settings, pdf)
        assert second is not None and second.revision == 2 and second.page_count == 2
        assert settings.locate(first.stored_path).is_file()
        assert first.stored_path != second.stored_path
        assert ingest(session, settings, tmp_path / "notes.txt") is None


def test_files_are_linked_by_company_name(client: TestClient, tmp_path: Path) -> None:
    aid = client.post(
        "/api/applications", json={"company": "Quayside Payments", "role": "R"}
    ).json()["id"]
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [tmp_path / "Job Applications"]
    pdf = make_pdf(tmp_path / "Job Applications" / "Quayside-Payments" / "Jordan Rivera resume.pdf")
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        row = ingest(session, settings, pdf)
    assert row is not None and row.job_application_id == aid
    assert row.match_reason == "file name mentions Quayside Payments"


@requires_typst
def test_exported_stint_pdf_is_linked_to_its_version(
    client: TestClient, seed_json: dict[str, Any], tmp_path: Path
) -> None:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    aid = client.post("/api/applications", json={"company": "Acme", "role": "R"}).json()["id"]
    vid = client.post(
        "/api/resumes/versions", json={"master_id": mid, "job_application_id": aid}
    ).json()["id"]
    client.post(f"/api/resumes/{vid}/compile")
    exported = tmp_path / "Resumes" / "final-final.pdf"
    exported.parent.mkdir(parents=True)
    exported.write_bytes(client.get(f"/api/resumes/{vid}/pdf").content)

    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [tmp_path / "Resumes"]
    [row] = client.post("/api/library/scan").json()
    assert row["resume_version_id"] == vid and row["job_application_id"] == aid
    assert row["match_reason"] == f"identical to compiled version {vid}"
    assert client.get(f"/api/library/files/{row['id']}/pdf").content == exported.read_bytes()


def test_live_watcher_versions_new_pdfs(tmp_path: Path) -> None:
    watched = tmp_path / "Resumes"
    watched.mkdir()
    settings = Settings(
        data_dir=tmp_path / "data",
        email_sync_interval_min=0,
        watch_enabled=True,
        watch_dirs=[watched, tmp_path / "does-not-exist"],
    )
    with local_client(create_app(settings, MemoryTokenStore())) as client:
        status = client.get("/api/library/status").json()
        assert status["watching"] is True
        assert [f["exists"] for f in status["folders"]] == [True, False]

        make_pdf(watched / "resume.pdf")
        deadline = time.monotonic() + 10
        files: list[dict[str, Any]] = []
        while time.monotonic() < deadline and not files:
            time.sleep(0.25)
            files = client.get("/api/library/files").json()
        assert [f["name"] for f in files] == ["resume.pdf"]


def test_app_bundles_and_hidden_folders_are_skipped(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "Applications"
    make_pdf(folder / "Acme" / "resume.pdf")
    make_pdf(folder / "Some.app" / "Contents" / "Resources" / "Help.pdf")
    make_pdf(folder / ".cache" / "thumb.pdf")
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [folder]
    names = [f["name"] for f in client.post("/api/library/scan").json()]
    assert names == ["resume.pdf"]


def test_settings_expand_home_in_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STINT_DATA_DIR", "~/stint-data")
    monkeypatch.setenv("STINT_WATCH_DIRS", '["~/Resumes", "~/Job Hunt"]')
    settings = Settings()
    home = Path.home()
    assert settings.data_dir == home / "stint-data"
    assert settings.watch_dirs == [home / "Resumes", home / "Job Hunt"]


def test_links_never_bring_in_files_from_elsewhere(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "Resumes"
    private = make_pdf(tmp_path / "Private" / "taxes.pdf")
    hidden = make_pdf(folder / ".hidden" / "draft.pdf", pages=2)
    bundled = make_pdf(folder / "Some.app" / "help.pdf", pages=3)
    make_pdf(folder / "real.pdf", pages=4)
    for name, target in (("a", private), ("b", hidden), ("c", bundled)):
        (folder / f"{name}.pdf").symlink_to(target)
    (folder / "linked").symlink_to(private.parent, target_is_directory=True)
    os.mkfifo(folder / "pipe.pdf")
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [folder]
    assert [f["name"] for f in client.post("/api/library/scan").json()] == ["real.pdf"]
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        for path in (private, folder / "a.pdf", folder / "linked" / "taxes.pdf", hidden):
            assert ingest(session, settings, path) is None


def test_half_written_files_wait_and_locked_ones_are_kept(
    client: TestClient, tmp_path: Path
) -> None:
    folder = tmp_path / "Resumes"
    whole = make_pdf(folder / "resume.pdf").read_bytes()
    (folder / "resume.pdf").write_bytes(whole[: len(whole) // 3])
    locked = PdfWriter()
    locked.add_blank_page(width=612, height=792)
    locked.encrypt("secret", algorithm="RC4-128")
    locked.write(folder / "locked.pdf")
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [folder]
    [row] = client.post("/api/library/scan").json()
    assert (row["name"], row["page_count"]) == ("locked.pdf", None)
    (folder / "resume.pdf").write_bytes(whole)
    [row] = client.post("/api/library/scan").json()
    assert (row["name"], row["revision"]) == ("resume.pdf", 1)


@pytest.mark.parametrize(
    ("company", "file", "matches"),
    [
        ("Meta", "metadata-notes.pdf", False),
        ("Meta", "Meta_resume.pdf", True),
        ("OpenAI", "Open AI cover letter.pdf", True),
        ("Quayside Payments", "QuaysidePayments-Resume2.pdf", True),
        ("Acme", "acmeresume.pdf", True),
        ("AI Labs", "ai-labs.pdf", True),
        ("AI Labs", "resume.pdf", False),
    ],
)
def test_company_names_match_whole_words(company: str, file: str, matches: bool) -> None:
    app = JobApplication(id=1, company=company, role="R")
    assert (_match_application(Path(file), [app]) is not None) == matches


def test_a_changed_copy_is_not_served(client: TestClient, tmp_path: Path) -> None:
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.watch_dirs = [tmp_path / "Resumes"]
    make_pdf(tmp_path / "Resumes" / "resume.pdf")
    [row] = client.post("/api/library/scan").json()
    url = f"/api/library/files/{row['id']}/pdf"
    res = client.get(url)
    assert res.status_code == 200
    assert res.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'self'" in res.headers["content-security-policy"]
    copy = settings.data_dir / "library" / f"{row['sha256']}.pdf"
    copy.write_bytes(b"%PDF- something else")
    assert client.get(url).status_code == 409
    copy.unlink()
    assert client.get(url).status_code == 404


def test_watching_recovers_and_finds_folders_made_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, later = tmp_path / "Resumes", tmp_path / "Job Applications"
    first.mkdir()
    settings = Settings(
        data_dir=tmp_path / "data",
        email_sync_interval_min=0,
        watch_enabled=True,
        watch_dirs=[first, later],
    )
    monkeypatch.setattr(watcher, "RECHECK_FOLDERS_S", 0.2)
    real, calls = watcher.awatch, []

    def fails_once(*args: Any, **kwargs: Any) -> Any:
        calls.append(args)
        if len(calls) == 1:
            raise OSError("too many open files")
        return real(*args, **kwargs)

    monkeypatch.setattr(watcher, "awatch", fails_once)
    with local_client(create_app(settings, MemoryTokenStore())) as client:
        make_pdf(later / "resume.pdf")
        deadline = time.monotonic() + 10
        files: list[dict[str, Any]] = []
        while time.monotonic() < deadline and not files:
            time.sleep(0.1)
            files = client.get("/api/library/files").json()
        assert [f["name"] for f in files] == ["resume.pdf"]
        assert client.get("/api/library/status").json()["watching"] is True
