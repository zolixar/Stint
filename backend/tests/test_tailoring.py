from __future__ import annotations

import copy
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.demo import demo_tailoring
from app.schemas.resume import ResumeDocument
from app.schemas.tailor import PlanBullet, PlanEntry, TailorPlan
from app.services.tailor import apply_plan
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


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("Served 300 requests a second", "Served 300% more traffic a second"),
        ("Served 300 requests a second", "Served 300 % more traffic a second"),
        ("Made builds 300 seconds faster", "Made builds 300× faster"),
        ("Kept p99 latency under 120 ms", "Kept p99 latency under 120 s"),
        ("Kept p99 latency under 120 ms", "Kept p99 latency under 120"),
        ("Stored 5 GB of events", "Stored 5 TB of events"),
        ("Led 3-5 engineers", "Led 3-6 engineers"),
        ("Changed churn by 5%", "Changed churn by -5%"),
    ],
)
def test_changing_a_unit_invents_a_number(before: str, after: str) -> None:
    assert "new_number" in {v.code for v in check_edit(before, after, "b")}


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("Cut latency by 40%, to 120 ms.", "Cut the latency by 40 % to 120ms."),
        ("Opened 3 US offices with 5 HR teams", "Opened 3 offices in the US with 5 teams for HR"),
        ("Grew revenue 3× in 2 min", "Grew revenue 3x in 2 min"),
        ("Led 3-5 engineers", "Led 3 to 5 engineers"),
        ("Led 3 to 5 engineers", "Led 3–5 engineers"),
        ("Ran payments in 2022–2024 for 40 teams", "Ran payments from 2022 to 2024 for 40 teams"),
        ("Cut costs 10—20%", "Cut costs by 10 to 20%"),
        ("Changed churn by -5% in a year", "In a year, changed churn by -5%"),
    ],
)
def test_the_same_number_written_differently_is_fine(before: str, after: str) -> None:
    assert "new_number" not in {v.code for v in check_edit(before, after, "b")}


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("Moved billing to PostgreSQL in a week", "Moved billing to Postgres in a week"),
        ("Moved billing to Postgres in a week", "Moved billing to PostgreSQL in a week"),
        ("Pushed prices over a WebSocket feed", "Pushed prices over a WebSockets feed"),
        ("Ran the jobs on K8s for a year", "Ran the jobs on Kubernetes for a year"),
    ],
)
def test_another_spelling_of_a_term_claims_nothing_new(before: str, after: str) -> None:
    assert check_edit(before, after, "b") == []


def test_a_related_term_is_still_new() -> None:
    edit = check_edit(
        "Moved billing to SQL in a week", "Moved billing to PostgreSQL in a week", "b"
    )
    assert [v.code for v in edit] == ["new_term"] and "PostgreSQL" in edit[0].message


def test_a_summary_may_be_longer_than_a_bullet(seed_json: dict[str, Any]) -> None:
    long = "Backend engineer who builds services. " * 20
    seed_json["basics"]["summary"] = long.strip()
    master = ResumeDocument.model_validate(seed_json)
    edited = copy.deepcopy(seed_json)
    edited["basics"]["summary"] = long.strip().replace("who builds", "building", 1)
    assert check_tailoring(master, ResumeDocument.model_validate(edited)) == []
    bullet = master.experience[0].highlights[0].id
    plan = TailorPlan(
        summary=edited["basics"]["summary"],
        experience=[
            PlanEntry(
                id=master.experience[0].id,
                bullets=[PlanBullet(id=bullet, text=f"{long} {long}")],
            )
        ],
    )
    applied = apply_plan(master, plan)
    assert [e.path for e in applied.edits] == ["basics.summary"]
    assert "too_long" in {v.code for r in applied.rejected for v in r.violations}


def test_an_edit_to_nothing_is_refused_not_a_crash(seed_json: dict[str, Any]) -> None:
    seed_json["experience"][0]["highlights"][0]["text"] = "—"
    master = ResumeDocument.model_validate(seed_json)
    job = master.experience[0]
    for proposed in ("   ", "…"):
        assert check_edit("—", proposed, "b")
        plan = TailorPlan(
            experience=[
                PlanEntry(id=job.id, bullets=[PlanBullet(id=job.highlights[0].id, text=proposed)])
            ]
        )
        applied = apply_plan(master, plan)
        assert len(applied.rejected) == 1
        assert applied.tailored.experience[0].highlights[0].text == "—"


def test_a_word_listed_twice_only_moves_when_it_moves(seed_json: dict[str, Any]) -> None:
    seed_json["skills"][0]["keywords"] = ["Python", "Go", "Python", "Bash"]
    master = ResumeDocument.model_validate(seed_json)

    def items(keywords: list[str]) -> list[tuple[str, str, bool]]:
        doc = copy.deepcopy(seed_json)
        doc["skills"][0]["keywords"] = keywords
        diff = diff_resumes(master, ResumeDocument.model_validate(doc))
        entry = next(e for e in diff.entries if e.id == master.skills[0].id)
        return [(i.value, i.status, i.moved) for i in entry.items]

    same = items(["Python", "Go", "Python", "Bash"])
    assert same == [(v, "kept", False) for v in ("Python", "Go", "Python", "Bash")]
    fewer = items(["Python", "Go", "Bash"])
    assert ("Python", "removed", False) in fewer and not any(moved for *_, moved in fewer)
