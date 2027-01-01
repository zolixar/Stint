"""The sample data: loads into an empty Stint and leaves without taking anything of yours."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app import cli
from app.config import Settings, get_settings
from app.models import EmailEvent, EmailProvider, LibraryFile, StatusEvent, utcnow
from app.services import sample
from app.services.compiler import CompileError
from tests.conftest import local_client, requires_typst

EMPTY = {"resumes": 0, "applications": 0, "versions": 0, "sample": False}


def _workspace(client: TestClient) -> dict[str, Any]:
    return _counts(client.get("/api/system/workspace").json())


def _counts(workspace: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in workspace.items() if k not in ("data_dir", "sample_data")}


@requires_typst
def test_sample_fills_an_empty_stint_and_leaves_nothing_behind(
    client: TestClient, settings: Settings
) -> None:
    assert _workspace(client) == EMPTY

    loaded = client.post("/api/system/sample")
    assert loaded.status_code == 201, loaded.text
    assert loaded.json()["data_dir"] == str(settings.data_dir)
    assert loaded.json()["sample_data"] == {
        "applications": 7,
        "resumes": 1,
        "versions": 2,
        "versions_for_own_jobs": 0,
        "own_versions_unlinked": 0,
    }
    assert _counts(loaded.json()) == {
        "resumes": 1,
        "applications": 7,
        "versions": 2,
        "sample": True,
    }
    versions = client.get("/api/resumes/versions").json()
    assert all(v["ats_passed"] for v in versions)
    pdf = client.get(f"/api/resumes/{versions[0]['id']}/pdf")
    assert pdf.status_code == 200
    assert "Jordan-Rivera-Resume-Tallgrass-Health.pdf" in pdf.headers["content-disposition"]
    assert len(list(settings.pdf_dir.glob("*.pdf"))) == 2

    jobs = {a["company"]: a["id"] for a in client.get("/api/applications").json()}
    projects = client.get(f"/api/applications/{jobs['Quayside Payments']}/github-matches").json()
    assert {m["name"] for m in projects["matches"]} == {"tidepool", "quarry"}

    again = client.post("/api/system/sample")
    assert again.status_code == 409
    assert again.json()["error"] == "workspace_not_empty"

    assert _counts(client.delete("/api/system/sample").json()) == EMPTY
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert session.exec(select(EmailEvent)).all() == []
        assert session.exec(select(StatusEvent)).all() == []
    assert list(settings.pdf_dir.glob("*.pdf")) == []
    assert list((settings.data_dir / "cache" / "github").glob("*")) == []


@requires_typst
def test_removing_the_sample_keeps_what_you_added(
    client: TestClient, settings: Settings, seed_json: dict[str, Any]
) -> None:
    client.post("/api/system/sample")
    sample_master = client.get("/api/master-resumes").json()[0]["id"]
    sample_job = client.get("/api/applications").json()[0]["id"]

    mine = client.post(
        "/api/master-resumes", json={"name": "Mine", "structured_json": seed_json}
    ).json()["id"]
    job = client.post("/api/applications", json={"company": "Real Co", "role": "Dev"}).json()["id"]

    def version(master: int, application: int) -> int:
        body = {"master_id": master, "job_application_id": application}
        created = client.post("/api/resumes/versions", json=body)
        assert created.status_code == 201, created.text
        version_id: int = created.json()["id"]
        assert client.post(f"/api/resumes/{version_id}/compile").status_code == 200
        return version_id

    for_my_job = version(mine, job)
    for_sample_job = version(mine, sample_job)
    of_sample_resume = version(sample_master, job)
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            EmailEvent(
                provider=EmailProvider.GMAIL,
                provider_message_id="real-1",
                sender="Someone <a@real.example>",
                subject="Hello",
                received_at=utcnow(),
                job_application_id=sample_job,
            )
        )
        session.add(
            LibraryFile(
                source_path="/x/resume.pdf",
                stored_path="/x/copy.pdf",
                sha256="0" * 64,
                size_bytes=1,
                resume_version_id=of_sample_resume,
            )
        )
        session.commit()

    warned = client.get("/api/system/workspace").json()["sample_data"]
    assert warned["versions"] == 3
    assert warned["versions_for_own_jobs"] == 1 and warned["own_versions_unlinked"] == 1
    marked = {m["id"]: m["sample"] for m in client.get("/api/master-resumes").json()}
    assert marked == {mine: False, sample_master: True}
    jobs = {a["id"]: a["sample"] for a in client.get("/api/applications").json()}
    assert jobs.pop(job) is False and set(jobs.values()) == {True}

    left = _counts(client.delete("/api/system/sample").json())
    assert left == {"resumes": 1, "applications": 1, "versions": 2, "sample": False}
    kept = {v["id"]: v for v in client.get("/api/resumes/versions").json()}
    assert set(kept) == {for_my_job, for_sample_job}
    assert kept[for_my_job]["job_application_id"] == job
    assert kept[for_sample_job]["job_application_id"] is None
    assert client.get(f"/api/resumes/{for_sample_job}/pdf").status_code == 200
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert [e.job_application_id for e in session.exec(select(EmailEvent)).all()] == [None]
        assert [f.resume_version_id for f in session.exec(select(LibraryFile)).all()] == [None]


def test_sample_loads_without_typst(client: TestClient, settings: Settings) -> None:
    settings.typst_bin = "no-such-typst"
    assert client.post("/api/system/sample").json()["versions"] == 2
    assert all(not v["compiled_pdf_path"] for v in client.get("/api/resumes/versions").json())


@requires_typst
def test_seed_demo_command_marks_only_the_sample(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from app.main import create_app

    monkeypatch.setenv("STINT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("STINT_EMAIL_SYNC_INTERVAL_MIN", "0")
    get_settings.cache_clear()
    try:
        assert cli.main(["seed", "--demo"]) == 0
        assert "Quayside Payments: compiled, ATS passed=True" in capsys.readouterr().out
        assert cli.main(["seed", "--demo"]) == 0
        assert "already seeded" in capsys.readouterr().out
        with local_client(create_app(Settings())) as client:
            assert _workspace(client)["sample"] is True
            assert _counts(client.delete("/api/system/sample").json()) == EMPTY
    finally:
        get_settings.cache_clear()


def test_a_failed_pdf_leaves_a_complete_sample(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*_: object) -> None:
        raise CompileError("out of memory")

    monkeypatch.setattr(sample, "compile_and_record", broken)
    res = client.post("/api/system/sample")
    assert res.status_code == 201
    assert _counts(res.json()) == {
        "resumes": 1,
        "applications": 7,
        "versions": 2,
        "sample": True,
    }


def test_a_failure_halfway_saves_nothing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*_: object) -> None:
        raise RuntimeError("halfway")

    monkeypatch.setattr(sample, "demo_history", broken)
    with pytest.raises(RuntimeError, match="halfway"):
        client.post("/api/system/sample")
    assert _counts(_workspace(client)) == EMPTY


def test_pressing_the_button_twice_loads_it_once(client: TestClient, settings: Settings) -> None:
    settings.typst_bin = "no-such-typst"
    with ThreadPoolExecutor(4) as pool:
        codes = list(pool.map(lambda _: client.post("/api/system/sample").status_code, range(4)))
    assert sorted(codes) == [201, 409, 409, 409]
    assert _workspace(client)["applications"] == 7
