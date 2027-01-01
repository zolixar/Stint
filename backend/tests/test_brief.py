from __future__ import annotations

import copy
import io
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader

from app.api import brief as brief_api
from app.demo import demo_tailoring
from app.services import compiler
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
    # Nothing verified mentions Rust: a real gap, listed after the evidence.
    assert coverage["Rust"]["coverage"] == "missing" and coverage["Rust"]["evidence"] == []
    order = [r["coverage"] for r in brief["requirements"]]
    assert order == sorted(order, key=["shown", "cut", "missing"].index)

    assert brief["version_id"] is not None and brief["source"] == "draft_version"
    assert brief["version_created_at"] and brief["master_name"]
    assert "has no PDF" in brief["notes"][0]
    assert brief["jd_markdown"] == JD


def test_brief_without_a_version_uses_the_master(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    aid = _setup(client, seed_json, with_version=False)
    brief = client.get(f"/api/applications/{aid}/brief").json()
    coverage = {r["keyword"]: r["coverage"] for r in brief["requirements"]}
    assert coverage["Bash"] == "shown" and coverage["Rust"] == "missing"
    assert "cut" not in coverage.values()
    assert "haven't made a version" in brief["notes"][0]
    assert brief["source"] == "full_resume" and brief["version_id"] is None


@requires_typst
def test_brief_pdf_is_one_page_plus_the_archived_jd(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    aid = _setup(client, seed_json)
    res = client.get(f"/api/applications/{aid}/brief.pdf")
    assert res.status_code == 200 and res.content.startswith(b"%PDF-")
    assert res.headers["content-disposition"].startswith("inline")
    pages = PdfReader(io.BytesIO(res.content)).pages
    assert len(pages) == 2
    first = pages[0].extract_text()
    assert "Gaps" in first and "Rust" in first and "Kafka" in first
    assert "Job description, as you saved it" in pages[1].extract_text()


def test_titles_descriptions_and_degrees_count_as_evidence(
    client: TestClient, volunteer_json: dict[str, Any]
) -> None:
    volunteer_json["basics"]["label"] = "Kotlin engineer"
    volunteer_json["projects"][0]["description"] = "A parser for Elixir projects"
    volunteer_json["experience"][0]["position"] = "Scala developer"
    volunteer_json["volunteering"][0]["position"] = "Haskell tutor"
    volunteer_json["education"][0]["area"] = "Machine learning"
    client.post("/api/master-resumes", json={"name": "M", "structured_json": volunteer_json})
    jd = "Kotlin, Elixir, Scala, Haskell and machine learning. Zig is a plus."
    aid = client.post(
        "/api/applications", json={"company": "Q", "role": "R", "archived_jd_markdown": jd}
    ).json()["id"]
    requirements = client.get(f"/api/applications/{aid}/brief").json()["requirements"]
    where = {r["keyword"]: [e["where"] for e in r["evidence"]] for r in requirements}
    assert where == {
        "Kotlin": ["headline"],
        "Elixir": ["project"],
        "Scala": ["job title"],
        "Haskell": ["volunteer role"],
        "machine learning": ["field of study"],
        "Zig": [],
    }


def test_the_brief_can_be_asked_for_another_resume(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    aid = _setup(client, seed_json)
    other = copy.deepcopy(seed_json)
    other["skills"].append({"id": "skill.extra", "name": "Extra", "keywords": ["Rust"]})
    mid = client.post(
        "/api/master-resumes", json={"name": "Other", "structured_json": other}
    ).json()["id"]

    def rust(**params: Any) -> tuple[Any, str]:
        brief = client.get(f"/api/applications/{aid}/brief", params=params).json()
        found = next(r for r in brief["requirements"] if r["keyword"] == "Rust")
        return brief["version_id"], found["coverage"]

    assert rust()[1] == "missing"
    # The version for this job was made from the first resume, so it says nothing about this one.
    assert rust(master_id=mid) == (None, "shown")
    missing = client.get(f"/api/applications/{aid}/brief", params={"master_id": 999})
    assert missing.status_code == 404


@requires_typst
def test_the_brief_pdf_is_built_once(
    client: TestClient, seed_json: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    aid = _setup(client, seed_json)
    built: list[Path] = []

    def compile_typst(data: Any, out: Path, *args: Any, **kwargs: Any) -> Any:
        built.append(out)
        return compiler.compile_typst(data, out, *args, **kwargs)

    monkeypatch.setattr(brief_api, "compile_typst", compile_typst)
    url = f"/api/applications/{aid}/brief.pdf"
    first = client.get(url)
    assert client.get(url).content == first.content and len(built) == 1
    cached = client.get(url, headers={"If-None-Match": first.headers["etag"]})
    assert cached.status_code == 304 and cached.content == b""
    assert "frame-ancestors" in first.headers["content-security-policy"]

    client.patch(f"/api/applications/{aid}", json={"role": "Another role"})
    assert client.get(url).headers["etag"] != first.headers["etag"]
    assert len(built) == 2 and [p.exists() for p in built] == [False, True]


@requires_typst
def test_a_second_pdf_is_named_as_the_source_and_never_as_what_was_sent(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    """Stint doesn't record which file left the computer, so it only says what it compares with."""
    aid = _setup(client, seed_json)
    first = client.get(f"/api/applications/{aid}/brief").json()["version_id"]
    client.post(f"/api/resumes/{first}/compile")
    client.patch(f"/api/applications/{aid}", json={"status": "Applied"})
    master = client.get("/api/master-resumes").json()[0]["id"]
    body = {"master_id": master, "job_application_id": aid}
    second = client.post("/api/resumes/versions", json=body).json()["id"]
    brief = client.get(f"/api/applications/{aid}/brief").json()
    assert (brief["version_id"], brief["source"]) == (first, "built_version")

    client.post(f"/api/resumes/{second}/compile")
    brief = client.get(f"/api/applications/{aid}/brief").json()
    assert (brief["version_id"], brief["source"]) == (second, "built_version")
    pdf = client.get(f"/api/applications/{aid}/brief.pdf").content
    text = " ".join(" ".join(p.extract_text() for p in PdfReader(io.BytesIO(pdf)).pages).split())
    assert "Compared with the latest built version, made" in text
    assert "Evidence in this resume" in text
    for said in (text.partition("Job description")[0], str(brief["notes"])):
        assert "you sent" not in said
