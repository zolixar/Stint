from __future__ import annotations

import copy
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.demo import demo_tailoring
from app.schemas.resume import ResumeDocument
from app.services.tailoring import check_edit, check_tailoring, diff_resumes


def _tailor(seed_json: dict[str, Any], mutate: Any) -> ResumeDocument:
    doc = copy.deepcopy(seed_json)
    mutate(doc)
    return ResumeDocument.model_validate(doc)


def _codes(master: ResumeDocument, tailored: ResumeDocument) -> set[str]:
    return {v.code for v in check_tailoring(master, tailored)}


# --------------------------------------------------------------------------- edit rules

ORIGINAL = "Migrated 40 cron jobs to Airflow DAGs with retries and alerting."


@pytest.mark.parametrize(
    ("after", "code"),
    [
        ("Migrated 45 cron jobs to Airflow DAGs with retries and alerting.", "new_number"),
        ("Migrated 40 cron jobs to Airflow DAGs on Kubernetes with retries.", "new_term"),
        (
            "Spearheaded migrating 40 cron jobs to Airflow DAGs with retries and alerting.",
            "buzzword",
        ),
        ("Owned the scheduling platform for 40 teams.", "rewrite_too_large"),
    ],
)
def test_edit_rules(after: str, code: str) -> None:
    assert code in {v.code for v in check_edit(ORIGINAL, after, "x")}


def test_minimal_edits_pass() -> None:
    assert (
        check_edit(ORIGINAL, "Moved 40 cron jobs to Airflow DAGs with retries and alerting.", "x")
        == []
    )
    assert check_edit(ORIGINAL, ORIGINAL.replace("40", "40"), "x") == []
    # A buzzword the master already used is not "introduced".
    assert (
        check_edit("Leveraged Redis for caching.", "Leveraged Redis for request caching.", "x")
        == []
    )


# --------------------------------------------------------------------------- structure rules


def test_demo_tailoring_passes_guardrails(seed_resume: ResumeDocument) -> None:
    tailored = ResumeDocument.model_validate(demo_tailoring(seed_resume.model_dump(mode="json")))
    assert check_tailoring(seed_resume, tailored) == []


def test_invented_bullet_is_rejected(
    seed_json: dict[str, Any], seed_resume: ResumeDocument
) -> None:
    def add(doc: dict[str, Any]) -> None:
        doc["experience"][0]["highlights"].append(
            {"id": "exp.ledgerline.99", "text": "Led a team of 40."}
        )

    assert "unknown_id" in _codes(seed_resume, _tailor(seed_json, add))


def test_bullet_cannot_change_parent(
    seed_json: dict[str, Any], seed_resume: ResumeDocument
) -> None:
    def move(doc: dict[str, Any]) -> None:
        doc["experience"][1]["highlights"].append(doc["experience"][0]["highlights"].pop())

    assert "parent_changed" in _codes(seed_resume, _tailor(seed_json, move))


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("experience", 0, "position"), "Staff Backend Engineer"),
        (("experience", 1, "start_date"), "2019-06"),
        (("education", 0, "score"), "GPA 4.0"),
        (("basics", "phone"), "+1 (555) 999-0000"),
    ],
)
def test_facts_are_locked(
    seed_json: dict[str, Any], seed_resume: ResumeDocument, path: tuple[Any, ...], value: str
) -> None:
    def change(doc: dict[str, Any]) -> None:
        target = doc
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value

    assert "fact_changed" in _codes(seed_resume, _tailor(seed_json, change))


def test_keywords_can_only_shrink(seed_json: dict[str, Any], seed_resume: ResumeDocument) -> None:
    def add(doc: dict[str, Any]) -> None:
        doc["skills"][0]["keywords"].append("Rust")

    assert "new_item" in _codes(seed_resume, _tailor(seed_json, add))


def test_entry_in_wrong_section(seed_json: dict[str, Any], seed_resume: ResumeDocument) -> None:
    def misplace(doc: dict[str, Any]) -> None:
        project = doc["projects"].pop()
        doc["experience"].append(
            {"id": project["id"], "company": "x", "position": "y", "start_date": "2020"}
        )

    assert "wrong_section" in _codes(seed_resume, _tailor(seed_json, misplace))


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [
        ("position", "Head of teaching", "fact_changed"),
        ("organization", "National Library", "fact_changed"),
        ("start_date", "2015-09", "fact_changed"),
        ("highlights", [{"id": "vol.library.9", "text": "Ran the library."}], "unknown_id"),
        (
            "highlights",
            [{"id": "vol.library.1", "text": "Taught a weekly beginner class for 120 adults."}],
            "new_number",
        ),
    ],
)
def test_volunteering_follows_the_same_guardrails(
    volunteer_json: dict[str, Any], field: str, value: Any, code: str
) -> None:
    master = ResumeDocument.model_validate(volunteer_json)

    def change(doc: dict[str, Any]) -> None:
        doc["volunteering"][0][field] = value

    assert code in _codes(master, _tailor(volunteer_json, change))


def test_volunteering_cannot_be_passed_off_as_a_job(volunteer_json: dict[str, Any]) -> None:
    master = ResumeDocument.model_validate(volunteer_json)

    def promote(doc: dict[str, Any]) -> None:
        role = doc["volunteering"].pop()
        role["company"] = role.pop("organization")
        doc["experience"].append(role)

    assert "wrong_section" in _codes(master, _tailor(volunteer_json, promote))


# --------------------------------------------------------------------------- diff


def test_dropped_volunteering_shows_in_the_diff(volunteer_json: dict[str, Any]) -> None:
    master = ResumeDocument.model_validate(volunteer_json)

    def drop(doc: dict[str, Any]) -> None:
        doc["volunteering"].pop(0)

    diff = diff_resumes(master, _tailor(volunteer_json, drop))
    rows = [(e.title, e.status) for e in diff.entries if e.section == "volunteering"]
    assert rows == [
        ("Coding tutor, City Library", "removed"),
        ("Founding member, Robotics Club", "kept"),
    ]
    assert (diff.stats.entries_removed, diff.stats.bullets_removed) == (1, 1)


def test_identical_version_has_empty_diff(seed_resume: ResumeDocument) -> None:
    diff = diff_resumes(seed_resume, seed_resume)
    assert diff.stats.is_identical
    assert diff.stats.bullets_unchanged == 10


def test_reordered_skills_alone_count_as_a_change(seed_resume: ResumeDocument) -> None:
    tailored = seed_resume.model_copy(deep=True)
    tailored.skills[0].keywords.reverse()
    stats = diff_resumes(seed_resume, tailored).stats
    assert (stats.skills_moved, stats.skills_removed, stats.header_changed) == (True, False, False)
    assert not stats.is_identical


def test_demo_diff(seed_resume: ResumeDocument) -> None:
    tailored = ResumeDocument.model_validate(demo_tailoring(seed_resume.model_dump(mode="json")))
    diff = diff_resumes(seed_resume, tailored)

    ledgerline = next(e for e in diff.entries if e.id == "exp.ledgerline")
    by_id = {b.id: b for b in ledgerline.bullets}
    assert by_id["exp.ledgerline.1"].status == "edited"
    assert by_id["exp.ledgerline.4"].status == "removed"
    assert [b.moved for b in ledgerline.bullets if b.status != "removed"].count(True) == 1
    # The removed bullet is placed where it sat in the master: last.
    assert ledgerline.bullets[-1].id == "exp.ledgerline.4"

    quarry = next(e for e in diff.entries if e.id == "proj.quarry")
    assert quarry.status == "removed" and all(b.status == "removed" for b in quarry.bullets)

    languages = next(e for e in diff.entries if e.id == "skill.languages")
    assert {i.value: i.status for i in languages.items}["Bash"] == "removed"

    summary = next(f for f in diff.basics if f.field == "summary")
    assert summary.status == "edited"

    s = diff.stats
    assert (s.bullets_edited, s.bullets_removed, s.entries_removed) == (1, 2, 1)
    assert s.entries_moved >= 1


# --------------------------------------------------------------------------- API


def _master(client: TestClient, seed_json: dict[str, Any]) -> int:
    res = client.post("/api/master-resumes", json={"name": "M", "structured_json": seed_json})
    mid: int = res.json()["id"]
    return mid


def test_api_creates_tailored_version_with_diff(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    mid = _master(client, seed_json)
    res = client.post(
        "/api/resumes/versions", json={"master_id": mid, "tailored_json": demo_tailoring(seed_json)}
    )
    assert res.status_code == 201, res.text
    version = res.json()
    assert version["diff_stats"]["bullets_edited"] == 1
    diff = client.get(f"/api/resumes/versions/{version['id']}/diff").json()
    assert diff["base"]["basics"]["name"] == "Jordan Rivera"
    assert any(e["status"] == "removed" for e in diff["entries"])


def test_api_rejects_invented_content_with_every_violation(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    mid = _master(client, seed_json)
    bad = copy.deepcopy(seed_json)
    bad["experience"][0]["highlights"][0]["text"] = (
        "Spearheaded the invoice reconciliation pipeline in Python and PostgreSQL, "
        "cutting nightly batch time from 3h 40m to 5m."
    )
    bad["experience"][0]["position"] = "Principal Engineer"
    res = client.post("/api/resumes/versions", json={"master_id": mid, "tailored_json": bad})
    assert res.status_code == 422
    body = res.json()
    assert body["error"] == "tailoring_rejected"
    codes = {v["code"] for v in body["detail"]["violations"]}
    assert {"buzzword", "new_number", "fact_changed"} <= codes
    assert client.get("/api/resumes/versions").json() == []  # nothing was stored


def test_api_preview_is_a_dry_run(client: TestClient, seed_json: dict[str, Any]) -> None:
    mid = _master(client, seed_json)
    res = client.post(
        "/api/resumes/preview-tailoring",
        json={"master_id": mid, "tailored_json": demo_tailoring(seed_json)},
    )
    assert res.status_code == 200
    assert res.json()["violations"] == [] and res.json()["diff"]["stats"]["bullets_removed"] == 2
    assert client.get("/api/resumes/versions").json() == []
