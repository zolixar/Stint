"""Regression tests for audit findings across guardrails, ATS, snapshots, analytics, email, and API."""

from __future__ import annotations

import copy
import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.models import ApplicationStatus, JobApplication, StatusEvent, StatusSource
from app.schemas.ats import EngineResult
from app.schemas.resume import ResumeDocument
from app.schemas.tailor import PlanBullet, PlanEntry, PlanSkillGroup, TailorPlan
from app.services.analytics import trace
from app.services.ats import _check_bullets, _flags, _Haystack, jd_keywords
from app.services.email.classify import MailMessage, classify
from app.services.email.match import match_application
from app.services.email.providers import PendingAuth
from app.services.mobile import Pairings
from app.services.snapshot import (
    Fetched,
    SnapshotError,
    extract,
    fetch,
    jd_similarity,
    listing_state,
    same_company,
)
from app.services.tailor import apply_plan, build_prompts
from app.services.tailoring import check_edit, check_tailoring


def test_tailoring_blocks_profile_tags_duplicates_acronyms_and_unit_swaps(
    seed_json: dict[str, Any],
) -> None:
    master = ResumeDocument.model_validate(seed_json)

    # 1. Profile network/username mutation rejected
    bad_profile = copy.deepcopy(seed_json)
    bad_profile["basics"]["profiles"][0]["username"] = "fake-ceo"
    v = check_tailoring(master, ResumeDocument.model_validate(bad_profile))
    assert any(item.code == "fact_changed" and "profiles" in item.path for item in v)

    # 2. Bullet tag injection rejected
    bad_tags = copy.deepcopy(seed_json)
    bad_tags["experience"][0]["highlights"][0]["tags"].append("rust")
    v = check_tailoring(master, ResumeDocument.model_validate(bad_tags))
    assert any(item.code == "new_item" and ".tags" in item.path for item in v)

    # 3. Duplicate keywords rejected
    dupes = copy.deepcopy(seed_json)
    dupes["skills"][0]["keywords"] = ["Python", "Python"]
    v = check_tailoring(master, ResumeDocument.model_validate(dupes))
    assert any(item.code == "duplicate_item" for item in v)

    # 4. Lowercased tech terms cannot bypass new_term guardrail
    v = check_edit(
        "Rebuilt the invoice pipeline in Python.",
        "Rebuilt the invoice pipeline in Python with mysql, oauth, grpc, and aws.",
        "b1",
    )
    assert any(item.code == "new_term" for item in v)

    # 5. Numeric unit / multiplier swap blocked
    v = check_edit(
        "Built the API serving 300 requests per second at p99 latency under 120 ms.",
        "Built the API serving 300x faster at p99 latency under 120% improvement.",
        "b2",
    )
    assert any(item.code == "new_number" for item in v)

    # 6. Overlong edit (>500 chars) rejected cleanly
    long_master = "Built " + "word " * 90 + "end."
    long_after = long_master + " extra words " * 8
    v = check_edit(long_master, long_after, "b3")
    assert any(item.code == "too_long" for item in v)


def test_apply_plan_handles_duplicate_skill_ids_and_prompt_injection(
    seed_json: dict[str, Any],
) -> None:
    master = ResumeDocument.model_validate(seed_json)
    plan = TailorPlan(
        experience=[
            PlanEntry(
                id=j.id,
                bullets=[PlanBullet(id=b.id) for b in j.highlights],
            )
            for j in master.experience
        ],
        projects=[],
        skills=[
            PlanSkillGroup(id="skill.backend", keywords=["FastAPI", "PostgreSQL"]),
            PlanSkillGroup(id="skill.backend", keywords=["Redis"]),
        ],
    )
    applied = apply_plan(master, plan)
    assert [g.id for g in applied.tailored.skills] == ["skill.backend"]
    assert "skill.backend" in applied.ignored_ids

    # Literal {resume_outline} in JD must not expand into a second resume copy
    _, user = build_prompts(master, "Looking for {resume_outline} experience.")
    assert user.count("EXPERIENCE (keep every entry)") == 1


def test_ats_fails_when_all_engines_fail_and_allows_duplicate_bullets(
    seed_json: dict[str, Any],
) -> None:
    flags = _flags(
        [
            EngineResult(engine="pypdf", status="error", detail="boom"),
            EngineResult(engine="pdfplumber", status="error", detail="boom"),
            EngineResult(engine="pdftotext", status="skipped", detail="missing"),
        ],
        fonts=[],
        pages=0,
    )
    assert any(f.severity == "error" and f.code == "no_extractors_succeeded" for f in flags)

    # Identical bullet text across two entries must not trigger a false reading-order error
    doc_data = copy.deepcopy(seed_json)
    repeated = "Maintained production services with on-call ownership."
    doc_data["experience"][0]["highlights"][0]["text"] = repeated
    doc_data["experience"][1]["highlights"][0]["text"] = repeated
    doc = ResumeDocument.model_validate(doc_data)
    raw = "\n".join(b.text for _, b in doc.iter_bullets())
    recovery, order = _check_bullets(doc, _Haystack(raw))
    assert recovery.missing == 0
    assert order.in_order is True

    # jd_keywords prefers canonical TECH_TERMS casing deterministically
    kws = jd_keywords("Experience with mysql, grpc, and postgresql required.", doc)
    assert "MySQL" in kws and "gRPC" in kws and "PostgreSQL" in kws


def test_snapshot_ssrf_and_extraction_fixes() -> None:
    for bad in (
        "http://127.0.0.1:8000/api/system/health",
        "http://localhost:11434/api/tags",
        "http://169.254.169.254/latest/meta-data/",
        "https://foo:bar/baz",
    ):
        with pytest.raises(SnapshotError):
            fetch(bad)

    # Redirect from public host to loopback is blocked
    def redirect_to_local(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://127.0.0.1:8000/api/applications"})

    with pytest.raises(SnapshotError, match="private|local"):
        fetch("https://jobs.example.com/1", transport=httpx.MockTransport(redirect_to_local))

    # Date-only validThrough stays open through end of day UTC
    html = """<html><head><script type="application/ld+json; charset=utf-8">
    {"@type": "JobPosting", "title": "Engineer", "validThrough": "2026-12-20",
     "description": "&lt;p&gt;Build Python APIs.&lt;/p&gt;"}
    </script></head><body></body></html>"""
    extracted = extract(html, "https://jobs.example.com/1")
    assert "Build Python APIs." in extracted.markdown
    assert "<p>" not in extracted.markdown
    state, _ = listing_state(
        Fetched("https://jobs.example.com/1", "https://jobs.example.com/1", 200, html),
        extracted,
        datetime(2026, 12, 20, 15, 0, tzinfo=UTC),
    )
    assert state.value == "open"

    # Script-tag i18n string must not falsely mark SPA page closed
    spa = (
        "<html><body><script>"
        'window.I18N={c:"This job is no longer accepting applications"};'
        "</script></body></html>"
    )
    spa_state, _ = listing_state(
        Fetched("https://jobs.example.com/2", "https://jobs.example.com/2", 200, spa),
        extract(spa, "https://jobs.example.com/2"),
        datetime(2026, 12, 20, tzinfo=UTC),
    )
    assert spa_state.value == "unknown"

    assert jd_similarity("", "") == 0.0
    assert same_company("東京ラボ", "大阪システム") is False
    assert same_company("The Company", "Inc.") is False


def test_analytics_trace_preserves_backdated_email_reply() -> None:
    day1 = datetime(2026, 12, 1, tzinfo=UTC)
    day3 = datetime(2026, 12, 3, tzinfo=UTC)
    day4 = datetime(2026, 12, 4, tzinfo=UTC)
    app = JobApplication(
        id=1,
        company="Quayside",
        role="Backend",
        status=ApplicationStatus.INTERVIEW,
        applied_at=day1,
    )
    events = [
        StatusEvent(
            id=1,
            job_application_id=1,
            from_status=ApplicationStatus.APPLIED,
            to_status=ApplicationStatus.INTERVIEW,
            source=StatusSource.EMAIL,
            changed_at=day3,
        ),
        StatusEvent(
            id=2,
            job_application_id=1,
            from_status=ApplicationStatus.SAVED,
            to_status=ApplicationStatus.APPLIED,
            source=StatusSource.MANUAL,
            changed_at=day4,
        ),
    ]
    journey = trace(app, events)
    assert journey.furthest == ApplicationStatus.INTERVIEW
    assert journey.replied is True
    assert journey.first_reply_at == day3


def test_email_classification_and_matching_regressions() -> None:
    now = datetime(2026, 12, 20, tzinfo=UTC)

    # On-site job confirmation is Applied, not Interview
    onsite_conf = MailMessage(
        "m1",
        "Acme <jobs@acme.com>",
        "Thank you for applying: Software Engineer (On-Site)",
        "We have received your application for our on-site role.",
        now,
    )
    verdict = classify(onsite_conf)
    assert verdict is not None and verdict.status == ApplicationStatus.APPLIED

    # Rejection mentioning "offer letter" is Rejected, not Offer
    rej = MailMessage(
        "m2",
        "Acme <jobs@acme.com>",
        "Update on your application",
        "Unfortunately we are unable to extend an offer letter at this time.",
        now,
    )
    verdict = classify(rej)
    assert verdict is not None and verdict.status == ApplicationStatus.REJECTED

    # Generic payment receipt is ignored
    receipt = MailMessage(
        "m3", "Stripe <billing@stripe.com>", "Receipt", "We have received your payment.", now
    )
    assert classify(receipt) is None

    # clever.co must not be treated as lever.co ATS; meet.google.com must not hijack Acme
    clever_app = JobApplication(id=1, company="Clever", role="Engineer", updated_at=now)
    acme_app = JobApplication(
        id=2, company="Acme", role="Backend", updated_at=now - timedelta(days=2)
    )
    google_app = JobApplication(id=3, company="Google", role="SWE", updated_at=now)

    clever_msg = MailMessage(
        "m4", "jobs@clever.co", "Interview", "Let's schedule an interview.", now
    )
    matched = match_application(clever_msg, [clever_app])
    assert matched is not None and matched.application.id == 1

    ats_msg = MailMessage(
        "m5",
        "Acme Recruiting <no-reply@greenhouse.io>",
        "Interview with Acme",
        "Join via https://meet.google.com/abc-defg-hij",
        now,
    )
    matched = match_application(ats_msg, [acme_app, google_app])
    assert matched is not None and matched.application.id == 2


def test_api_validation_csrf_oauth_ttl_and_pairing_thread_safety(client: TestClient) -> None:
    # Explicit null on non-nullable field -> 422 instead of 500
    created = client.post("/api/applications", json={"company": "Acme", "role": "SWE"}).json()
    res = client.patch(f"/api/applications/{created['id']}", json={"company": None})
    assert res.status_code == 422

    # javascript: URL rejected at API boundary
    res = client.post(
        "/api/applications",
        json={"company": "Acme", "role": "SWE", "job_url": "javascript:alert(1)"},
    )
    assert res.status_code == 422

    # Cross-origin mutating request rejected with 403, also from a sandboxed frame ("null")
    for origin in ("https://evil.example.com", "null"):
        res = client.post(
            "/api/applications",
            json={"company": "Evil", "role": "SWE"},
            headers={"Origin": origin},
        )
        assert res.status_code == 403, origin
        assert client.post("/api/system/sample", headers={"Origin": origin}).status_code == 403

    # Negative limit rejected
    assert client.get("/api/email/events", params={"limit": -1}).status_code == 422

    # Expired OAuth pending state rejected in callback
    pending = client.app.state.oauth_pending  # type: ignore[attr-defined]
    stale = pending.add(
        PendingAuth(
            provider="gmail",
            verifier="v",
            redirect_uri="http://127.0.0.1:8000/cb",
            created=time.monotonic() - 900,
        )
    )
    page = client.get("/api/email/oauth/callback", params={"state": stale, "code": "abc"})
    assert "expired" in page.text.lower()

    # Pairings.redeem() allows only one concurrent winner
    pairings = Pairings()
    code, _ = pairings.issue()
    winners: list[bool] = []
    barrier = threading.Barrier(8)

    def attempt() -> None:
        barrier.wait()
        winners.append(pairings.redeem(code))

    threads = [threading.Thread(target=attempt) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sum(winners) == 1
