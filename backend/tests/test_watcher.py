from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from sqlmodel import Session

from app.config import Settings
from app.main import create_app
from app.services.email.tokens import MemoryTokenStore
from app.services.watcher import ingest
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
    pdf = make_pdf(tmp_path / "Resumes" / "resume.pdf")
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        first = ingest(session, settings, pdf)
        assert first is not None and first.revision == 1 and first.page_count == 1
        assert ingest(session, settings, pdf) is None  # unchanged: nothing recorded
        make_pdf(pdf, pages=2)  # re-exported over the same name
        second = ingest(session, settings, pdf)
        assert second is not None and second.revision == 2 and second.page_count == 2
        assert Path(first.stored_path).is_file() and first.stored_path != second.stored_path
        assert ingest(session, settings, tmp_path / "notes.txt") is None


def test_files_are_linked_by_company_name(client: TestClient, tmp_path: Path) -> None:
    aid = client.post(
        "/api/applications", json={"company": "Quayside Payments", "role": "R"}
    ).json()["id"]
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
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
