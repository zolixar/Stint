from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from pypdf import PdfReader

from app.demo import demo_tailoring
from tests.conftest import requires_typst

JD = """Senior Platform Engineer. You'll build Python services that consume Kafka, write Bash
tooling for deploys, and help us adopt Rust for the hot path."""


def _setup(client: TestClient, seed_json: dict[str, Any], *, with_version: bool = True) -> int:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    aid = client.post(
        "/api/applications",
        json={
            "company": "Quayside",
            "role": "Platform",
            "status": "Interview",
            "archived_jd_markdown": JD,
        },
    ).json()["id"]
    if with_version:
        res = client.post(
            "/api/resumes/versions",
            json={
                "master_id": mid,
                "job_application_id": aid,
                "tailored_json": demo_tailoring(seed_json),
            },
        )
        assert res.status_code == 201, res.text
    return aid


def test_brief_sorts_requirements_into_shown_cut_and_missing(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    aid = _setup(client, seed_json)
    brief = client.get(f"/api/applications/{aid}/brief").json()
    coverage = {r["keyword"]: r for r in brief["requirements"]}

    assert coverage["Kafka"]["coverage"] == "shown"
    assert coverage["Kafka"]["evidence"][0]["ref"] == "exp.ledgerline.2"
    # The demo version dropped Bash from skills, but the master still backs it.
    assert coverage["Bash"]["coverage"] == "cut"
    assert coverage["Bash"]["evidence"][0]["where"] == "skills"
    # Nothing verified mentions Rust: a real gap, listed first.
    assert coverage["Rust"]["coverage"] == "missing" and coverage["Rust"]["evidence"] == []
    assert brief["requirements"][0]["coverage"] == "missing"

    assert brief["version_id"] is not None
    assert "Version" in brief["notes"][0] and "never compiled" in brief["notes"][0]
    assert brief["jd_markdown"] == JD


def test_brief_without_a_version_uses_the_master(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    aid = _setup(client, seed_json, with_version=False)
    brief = client.get(f"/api/applications/{aid}/brief").json()
    coverage = {r["keyword"]: r["coverage"] for r in brief["requirements"]}
    assert coverage["Bash"] == "shown" and coverage["Rust"] == "missing"
    assert "cut" not in coverage.values()
    assert "No resume version" in brief["notes"][0]


@requires_typst
def test_brief_pdf_is_one_page_plus_the_archived_jd(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    aid = _setup(client, seed_json)
    res = client.get(f"/api/applications/{aid}/brief.pdf")
    assert res.status_code == 200 and res.content.startswith(b"%PDF-")
    assert res.headers["content-disposition"].startswith("inline")
    path = client.app.state.settings.data_dir / "briefs" / f"application-{aid}.pdf"  # type: ignore[attr-defined]
    pages = PdfReader(path).pages
    assert len(pages) == 2
    first = pages[0].extract_text()
    assert "Gaps" in first and "Rust" in first and "Kafka" in first
    assert "Job description, as archived" in pages[1].extract_text()
