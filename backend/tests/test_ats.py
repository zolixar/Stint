from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.config import Settings
from app.models import JobApplication
from app.schemas.ats import ATSReport
from app.schemas.resume import ResumeDocument
from app.services.ats import (
    _check_bullets,
    _Haystack,
    glyph_issues,
    jd_keywords,
    keyword_coverage,
    mentions,
    normalize,
    run_ats_test,
    term_pattern,
)
from app.services.compiler import compile_resume
from tests.conftest import FIXTURES, requires_pdftotext, requires_typst

JD = """
## Senior Backend Engineer
You will own Python services on Kubernetes, stream events through Kafka and expose GraphQL
and REST APIs. Rust is a plus. We value the rest of the usual: code review and on-call.
Experience with C++ is not required.
"""

# --------------------------------------------------------------------------- pure units


def test_normalize_handles_typography() -> None:
    assert normalize("Cut ﬁles – fast now") == "cut files - fast now"
    assert normalize("event-\n  driven") == "event-driven"
    assert normalize("“quoted” it’s") == '"quoted" it\'s'


def test_bullet_levels_and_reading_order(seed_resume: ResumeDocument) -> None:
    bullets = [b for _, b in seed_resume.iter_bullets()]
    swapped = [bullets[1], bullets[0], *bullets[2:]]
    text = "\n".join(b.text for b in swapped)
    text = text.replace(bullets[2].text, bullets[2].text.replace(" ", ""))  # words run together
    text = text.replace(bullets[3].text, "")  # dropped entirely

    recovery, order = _check_bullets(seed_resume, _Haystack(text))
    levels = {c.id: c.level for c in recovery.checks}
    assert levels[bullets[0].id] == "exact"
    assert levels[bullets[2].id] == "spacing_only"
    assert levels[bullets[3].id] == "missing"
    assert recovery.missing == 1 and recovery.spacing_only == 1
    assert not order.in_order
    assert len(order.out_of_order_ids) == 1
    assert order.out_of_order_ids[0] in {bullets[0].id, bullets[1].id}


def test_glyph_issue_detection() -> None:
    kinds = {g.kind for g in glyph_issues("Hello (cid:42)  ﬁ � \x07 ok")}
    assert kinds == {"cid", "private_use", "ligature", "replacement_char", "control_char"}
    assert glyph_issues("plain ascii\nwith newlines\fand form feeds") == []


def test_jd_keyword_extraction_respects_boundaries(seed_resume: ResumeDocument) -> None:
    keywords = jd_keywords(JD, seed_resume)
    assert {"Python", "Kubernetes", "Kafka", "GraphQL", "REST", "Rust", "C++"} <= set(keywords)
    assert "code review" in keywords and "on-call" in keywords
    # "REST" is an acronym: the lowercase word "rest" must not count.
    assert jd_keywords("enjoy the rest of the day", seed_resume) == []
    # Bare "Go" is not in the lexicon; it only counts because the candidate lists it as a skill.
    assert "Go" in jd_keywords("Go experience preferred", seed_resume)


# --------------------------------------------------------------------------- real PDFs


@pytest.fixture
def seed_pdf(seed_resume: ResumeDocument, settings: Settings, tmp_path: Path) -> Path:
    return compile_resume(seed_resume, tmp_path / "seed.pdf", settings).pdf_path


@requires_typst
def test_seed_pdf_survives_every_engine(
    seed_pdf: Path, seed_resume: ResumeDocument, settings: Settings
) -> None:
    report = run_ats_test(seed_pdf, seed_resume, settings)
    ok = [e for e in report.engines if e.status == "ok"]
    assert {e.engine for e in ok} >= {"pypdf", "pdfplumber"}
    for engine in ok:
        assert engine.bullets is not None and engine.reading_order is not None
        assert engine.bullets.exact == engine.bullets.total == 10, engine.engine
        assert engine.reading_order.in_order, engine.engine
        assert all(c.level == "exact" for c in engine.contact), (engine.engine, engine.contact)
        assert engine.glyph_issues == []
        assert "Jordan Rivera" in engine.raw_text
    assert report.fonts and all(f.has_to_unicode and f.embedded for f in report.fonts)
    assert report.passed, [f.model_dump() for f in report.flags]


@requires_typst
@requires_pdftotext
def test_pdftotext_engine_runs_when_installed(
    seed_pdf: Path, seed_resume: ResumeDocument, settings: Settings
) -> None:
    report = run_ats_test(seed_pdf, seed_resume, settings)
    engine = next(e for e in report.engines if e.engine == "pdftotext")
    assert engine.status == "ok"
    assert engine.bullets is not None and engine.bullets.ratio == 1.0


@requires_typst
def test_missing_pdftotext_degrades_gracefully(
    seed_pdf: Path, seed_resume: ResumeDocument, tmp_path: Path
) -> None:
    settings = Settings(data_dir=tmp_path, pdftotext_bin="pdftotext-not-installed")
    report = run_ats_test(seed_pdf, seed_resume, settings)
    engine = next(e for e in report.engines if e.engine == "pdftotext")
    assert engine.status == "skipped"
    assert engine.detail is not None and "poppler" in engine.detail
    assert report.passed  # a skipped optional engine is info, not an error
    assert any(f.code == "engine_skipped" and f.severity == "info" for f in report.flags)


@requires_typst
def test_two_column_layout_is_flagged(
    seed_resume: ResumeDocument, settings: Settings, tmp_path: Path
) -> None:
    pdf = compile_resume(
        seed_resume, tmp_path / "two.pdf", settings, template=FIXTURES / "two_column.typ"
    ).pdf_path
    report = run_ats_test(pdf, seed_resume, settings)
    assert not report.passed
    plumber = next(e for e in report.engines if e.engine == "pdfplumber")
    assert plumber.bullets is not None and plumber.bullets.missing > 0
    codes = {(f.code, tuple(f.engines)) for f in report.flags}
    assert ("bullets_missing", ("pdfplumber",)) in codes
    assert any(code == "engine_disagreement" for code, _ in codes)
    # Contact info is all present in the fixture: only the layout should be blamed.
    assert not any(f.code == "contact_unreadable" for f in report.flags)


@requires_typst
def test_keyword_coverage_against_extracted_text(
    seed_pdf: Path, seed_resume: ResumeDocument, settings: Settings
) -> None:
    report = run_ats_test(seed_pdf, seed_resume, settings, jd_text=JD)
    kc = report.engines[0].keyword_coverage
    assert kc is not None and kc.jd_source == "request"
    assert {"Python", "Kubernetes", "Kafka"} <= set(kc.matched)
    assert {"GraphQL", "Rust", "C++"} <= set(kc.missing)
    assert any(f.code == "keywords_missing" and f.severity == "info" for f in report.flags)


# --------------------------------------------------------------------------- API end-to-end


def _make_version(client: TestClient, seed_json: dict[str, Any], app_id: int | None = None) -> int:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    res = client.post(
        "/api/resumes/versions", json={"master_id": mid, "job_application_id": app_id}
    )
    assert res.status_code == 201, res.text
    vid: int = res.json()["id"]
    return vid


@requires_typst
def test_compile_then_ats_test_end_to_end(client: TestClient, seed_json: dict[str, Any]) -> None:
    vid = _make_version(client, seed_json)

    early = client.post(f"/api/resumes/{vid}/ats-test", json={})
    assert early.status_code == 409 and "no PDF yet" in early.json()["detail"]

    compiled = client.post(f"/api/resumes/{vid}/compile")
    assert compiled.status_code == 200, compiled.text
    sha = compiled.json()["pdf_sha256"]
    assert client.post(f"/api/resumes/{vid}/compile").json()["pdf_sha256"] == sha  # deterministic

    pdf = client.get(compiled.json()["pdf_url"])
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"
    assert pdf.headers["content-disposition"] == 'inline; filename="Jordan-Rivera-Resume.pdf"'
    assert pdf.content.startswith(b"%PDF-")

    res = client.post(f"/api/resumes/{vid}/ats-test", json={"jd_text": JD})
    assert res.status_code == 200, res.text
    report = ATSReport.model_validate(res.json())
    assert report.passed and report.pdf_sha256 == sha
    assert all(e.raw_text for e in report.engines if e.status == "ok")

    stored = client.get(f"/api/resumes/{vid}/ats-report")
    assert stored.status_code == 200 and stored.json()["pdf_sha256"] == sha
    assert client.get(f"/api/resumes/versions/{vid}").json()["has_ats_report"] is True


@requires_typst
def test_tampered_pdf_is_refused(client: TestClient, seed_json: dict[str, Any]) -> None:
    vid = _make_version(client, seed_json)
    client.post(f"/api/resumes/{vid}/compile")
    path = Path(client.get(f"/api/resumes/versions/{vid}").json()["compiled_pdf_path"])
    path.write_bytes(path.read_bytes() + b"\n% edited\n")
    res = client.post(f"/api/resumes/{vid}/ats-test")
    assert res.status_code == 409 and "changed after Stint built it" in res.json()["detail"]


@requires_typst
def test_ats_test_uses_linked_application_jd(client: TestClient, seed_json: dict[str, Any]) -> None:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        application = JobApplication(company="Acme", role="Backend", archived_jd_markdown=JD)
        session.add(application)
        session.commit()
        session.refresh(application)
        app_id = application.id
    vid = _make_version(client, seed_json, app_id)
    client.post(f"/api/resumes/{vid}/compile")
    report = client.post(f"/api/resumes/{vid}/ats-test").json()
    kc = report["engines"][0]["keyword_coverage"]
    assert kc["jd_source"] == "job_application"
    assert "Kafka" in kc["matched"] and "GraphQL" in kc["missing"]


def test_spellings_of_one_thing_are_one_keyword(seed_resume: ResumeDocument) -> None:
    jd = "We use Postgres and PostgreSQL, K8s, WebSockets, LLMs and Golang. Go-to-market is ours."
    keywords = jd_keywords(jd, seed_resume)
    assert "PostgreSQL" in keywords and "Postgres" not in keywords
    assert {"K8s", "WebSockets", "LLMs", "Golang"} <= set(keywords)
    text = "Ran PostgreSQL on Kubernetes, a WebSocket gateway, an LLM service, all in Go."
    coverage = keyword_coverage(keywords, _Haystack(text), "request")
    assert coverage.missing == []
    assert not mentions("Led the Go-to-market plan and the go-live", "Golang")
    assert not mentions("We go far", "Golang")


def test_terms_are_normalized_like_the_text() -> None:
    assert term_pattern("event‑driven").search(normalize("Event-driven design"))
