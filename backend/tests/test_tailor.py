from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings
from app.demo import DEMO_JD
from app.schemas.resume import ResumeDocument
from app.schemas.tailor import TailorPlan
from app.services import tailor as tailor_service
from app.services.llm import (
    OllamaProvider,
    OpenAICompatibleProvider,
    ProviderError,
    ProviderUnavailable,
    provider_from_settings,
)
from app.services.tailor import apply_plan, build_prompts, rank_plan, request_plan
from app.services.tailoring import check_tailoring


@dataclass
class FakeProvider:
    replies: list[str]
    name: str = "fake"
    model: str = "fake-1"
    calls: list[tuple[str, str]] = field(default_factory=list)

    def complete_json(self, system: str, user: str, schema: dict[str, Any]) -> str:
        self.calls.append((system, user))
        return self.replies.pop(0)


def _plan(**overrides: Any) -> dict[str, Any]:
    plan: dict[str, Any] = {
        "summary": None,
        "experience": [
            {
                "id": "exp.ledgerline",
                "bullets": [
                    {"id": "exp.ledgerline.2"},
                    {
                        "id": "exp.ledgerline.1",
                        # Good: same facts, a few words changed.
                        "text": "Rebuilt the invoice reconciliation pipeline in Python and "
                        "PostgreSQL, cutting the nightly batch from 3h 40m to 25m.",
                        "reason": "JD: keep PostgreSQL fast",
                    },
                    {
                        "id": "exp.ledgerline.3",
                        # Bad: invents a number.
                        "text": "Introduced OpenTelemetry tracing across 30 services and wrote "
                        "the runbooks used in the on-call rotation.",
                    },
                    {"id": "exp.ledgerline.99"},  # Bad: no such bullet
                ],
            }
            # exp.parcelbird left out: it must be kept anyway
        ],
        "projects": [{"id": "proj.tidepool", "bullets": [{"id": "proj.tidepool.1"}]}],
        "skills": [{"id": "skill.backend", "keywords": ["Kafka", "PostgreSQL", "Rust"]}],
    }
    plan.update(overrides)
    return plan


# --------------------------------------------------------------------------- prompts


def test_prompt_carries_rules_ids_and_buzzwords(seed_resume: ResumeDocument) -> None:
    system, user = build_prompts(seed_resume, DEMO_JD)
    assert "Never add a number" in system
    assert "spearheaded" in system and "{buzzwords}" not in system
    assert "[exp.ledgerline.1] Rebuilt the invoice" in user
    assert "Quayside Payments" in user
    assert "{job_description}" not in user and "{resume_outline}" not in user


# --------------------------------------------------------------------------- apply_plan


def test_apply_plan_keeps_good_edits_and_reverts_bad_ones(seed_resume: ResumeDocument) -> None:
    applied = apply_plan(seed_resume, TailorPlan.model_validate(_plan()))
    t = applied.tailored

    ledgerline = t.experience[0]
    assert [b.id for b in ledgerline.highlights] == [
        "exp.ledgerline.2",
        "exp.ledgerline.1",
        "exp.ledgerline.3",
    ]
    assert ledgerline.highlights[1].text.startswith("Rebuilt the invoice reconciliation")
    assert "the nightly batch" in ledgerline.highlights[1].text
    # The invented "30 services" edit was reverted to the master's "14 services".
    assert "14 services" in ledgerline.highlights[2].text
    assert [r.violations[0].code for r in applied.rejected] == ["new_number"]
    assert [e.bullet_id for e in applied.edits] == ["exp.ledgerline.1"]

    # Jobs can't be dropped; the omitted one comes back with a note.
    assert [e.id for e in t.experience] == ["exp.ledgerline", "exp.parcelbird"]
    assert any("exp.parcelbird" in n for n in applied.notes)
    # Projects can be dropped; skill keywords can only shrink.
    assert [p.id for p in t.projects] == ["proj.tidepool"]
    assert t.skills[0].keywords == ["Kafka", "PostgreSQL"]
    assert any("Rust" in n for n in applied.notes)

    assert "exp.ledgerline.99" in applied.ignored_ids
    assert check_tailoring(seed_resume, t) == []


def test_apply_plan_ignores_ids_from_other_sections(seed_resume: ResumeDocument) -> None:
    plan = _plan(
        experience=[
            {"id": "exp.ledgerline", "bullets": [{"id": "exp.parcelbird.1"}]},  # wrong parent
            {"id": "proj.quarry", "bullets": []},  # a project posing as a job
        ]
    )
    applied = apply_plan(seed_resume, TailorPlan.model_validate(plan))
    assert {"exp.parcelbird.1", "proj.quarry"} <= set(applied.ignored_ids)
    # No valid bullets were chosen for ledgerline, so all of them were kept.
    assert len(applied.tailored.experience[0].highlights) == 4


def test_summary_edit_goes_through_guardrails(seed_resume: ResumeDocument) -> None:
    applied = apply_plan(
        seed_resume,
        TailorPlan.model_validate(
            _plan(summary="Visionary backend engineer with ten years of experience.")
        ),
    )
    assert applied.tailored.basics.summary == seed_resume.basics.summary
    assert {
        v.code for r in applied.rejected if r.path == "basics.summary" for v in r.violations
    } >= {
        "buzzword",
        "rewrite_too_large",
    }


# --------------------------------------------------------------------------- deterministic ranking


def test_rank_plan_orders_by_job_keywords_without_edits(seed_resume: ResumeDocument) -> None:
    jd = "We use Kafka and Airflow heavily."
    applied = apply_plan(seed_resume, rank_plan(seed_resume, jd))
    ledgerline, parcelbird = applied.tailored.experience
    assert ledgerline.highlights[0].id == "exp.ledgerline.2"  # the Kafka bullet
    assert parcelbird.highlights[0].id == "exp.parcelbird.2"  # the Airflow bullet
    assert applied.edits == [] and applied.rejected == []
    backend = next(g for g in applied.tailored.skills if g.id == "skill.backend")
    assert backend.keywords[:2] == ["Kafka", "Airflow"]


# --------------------------------------------------------------------------- providers


def test_volunteering_is_always_kept_and_never_sent_to_a_model(
    volunteer_json: dict[str, Any],
) -> None:
    master = ResumeDocument.model_validate(volunteer_json)
    system, user = build_prompts(master, DEMO_JD)
    assert "City Library" not in system + user
    for plan in (TailorPlan.model_validate(_plan()), rank_plan(master, DEMO_JD)):
        assert apply_plan(master, plan).tailored.volunteering == master.volunteering


def test_request_plan_retries_once_on_bad_json(seed_resume: ResumeDocument) -> None:
    provider = FakeProvider(["{not json", json.dumps(_plan())])
    plan = request_plan(provider, seed_resume, DEMO_JD)
    assert plan.experience[0].id == "exp.ledgerline"
    assert len(provider.calls) == 2 and "not valid for the schema" in provider.calls[1][1]


def test_request_plan_gives_up_after_two_bad_replies(seed_resume: ResumeDocument) -> None:
    provider = FakeProvider(['{"experience": "nope"}', '{"extra": 1, "experience": []}'])
    with pytest.raises(ProviderError, match="twice"):
        request_plan(provider, seed_resume, DEMO_JD)


def test_ollama_provider_sends_schema_and_reads_content() -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"message": {"content": '{"ok": true}'}})

    provider = OllamaProvider("http://ollama.test", "m", 5, transport=httpx.MockTransport(handler))
    assert provider.complete_json("sys", "user", {"type": "object"}) == '{"ok": true}'
    assert seen["format"] == {"type": "object"}
    assert seen["options"]["temperature"] == 0
    assert seen["stream"] is False


def test_ollama_errors_are_actionable() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    down = OllamaProvider("http://ollama.test", "m", 5, transport=httpx.MockTransport(refuse))
    with pytest.raises(ProviderUnavailable, match="brew install ollama"):
        down.complete_json("s", "u", {})

    missing = OllamaProvider(
        "http://ollama.test", "m", 5, transport=httpx.MockTransport(lambda r: httpx.Response(404))
    )
    with pytest.raises(ProviderUnavailable, match="ollama pull m"):
        missing.complete_json("s", "u", {})


def test_openai_request_uses_key_and_outline(seed_resume: ResumeDocument) -> None:
    settings = Settings(llm_provider="openai", openai_api_key=SecretStr(" test-secret "))
    provider = provider_from_settings(settings)
    assert isinstance(provider, OpenAICompatibleProvider)
    assert "test-secret" not in repr(provider)

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.openai.com/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer test-secret"
        body = json.loads(request.content)
        assert body["model"] == settings.openai_model
        assert "temperature" not in body
        assert "test-secret" not in request.content.decode()
        user = body["messages"][1]["content"]
        assert DEMO_JD.strip() in user and "exp.ledgerline.1" in user
        assert seed_resume.basics.email not in user
        output = body["response_format"]["json_schema"]
        assert output["strict"] is True
        schema = output["schema"]
        for obj in (schema, *schema["$defs"].values()):
            assert obj["additionalProperties"] is False
            assert obj["required"] == list(obj["properties"])
            assert all("default" not in p for p in obj["properties"].values())
        return httpx.Response(
            200, json={"choices": [{"message": {"content": json.dumps(_plan())}}]}
        )

    provider.transport = httpx.MockTransport(handler)
    plan = request_plan(provider, seed_resume, DEMO_JD)
    assert plan.experience[0].id == "exp.ledgerline"


def test_api_error_does_not_echo_upstream_response() -> None:
    provider = OpenAICompatibleProvider(
        "https://api.test/v1",
        "m",
        "test-secret",
        5,
        transport=httpx.MockTransport(lambda r: httpx.Response(400, text="test-secret")),
    )
    with pytest.raises(ProviderError, match="HTTP 400") as exc:
        provider.complete_json("s", "u", {})
    assert "test-secret" not in str(exc.value)


# --------------------------------------------------------------------------- API


def _setup(client: TestClient, seed_json: dict[str, Any]) -> tuple[int, int]:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    aid = client.post(
        "/api/applications",
        json={"company": "Quayside", "role": "Platform", "archived_jd_markdown": DEMO_JD},
    ).json()["id"]
    return mid, aid


def test_api_status_only_exposes_host_model_and_key_presence(
    client: TestClient,
    settings: Settings,
) -> None:
    settings.llm_provider = "openai"
    settings.openai_base_url = "https://user:password@api.test/v1?secret=example"
    settings.openai_api_key = SecretStr("test-secret")
    assert client.get("/api/system/tailoring").json() == {
        "provider": "openai",
        "chosen": True,
        "ready": True,
        "ollama_model": settings.ollama_model,
        "openai_model": settings.openai_model,
        "openai_host": "api.test",
        "openai_key": "settings",
    }
    assert [t["name"] for t in client.get("/api/system/tools").json()] == ["typst", "pdftotext"]


@pytest.mark.parametrize("key", ["", "   "])
def test_blank_api_key_never_calls_a_model(
    client: TestClient,
    settings: Settings,
    seed_json: dict[str, Any],
    key: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings.llm_provider = "openai"
    settings.openai_api_key = Settings(openai_api_key=SecretStr(key)).openai_api_key
    monkeypatch.setattr(
        httpx.Client, "send", lambda *a, **kw: pytest.fail("unexpected network request")
    )
    status = client.get("/api/system/tailoring").json()
    assert (status["ready"], status["openai_key"]) == (False, None)
    mid, aid = _setup(client, seed_json)
    data = {"master_id": mid, "job_application_id": aid}
    res = client.post("/api/resumes/tailor", json={**data, "method": "llm"})
    assert res.status_code == 424
    assert "Settings" in res.json()["message"]
    assert client.post("/api/resumes/tailor", json=data).json()["method"] == "keywords"


def test_api_auto_falls_back_to_keywords_when_ollama_is_down(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    client.app.state.settings.ollama_url = "http://127.0.0.1:9"  # type: ignore[attr-defined]
    mid, aid = _setup(client, seed_json)
    res = client.post("/api/resumes/tailor", json={"master_id": mid, "job_application_id": aid})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["method"] == "keywords"
    assert "Ollama isn't running" in body["fallback_reason"]
    assert body["edits"] == []
    assert client.get("/api/resumes/versions").json() == []  # a proposal is never stored


def test_api_llm_mode_reports_missing_ollama(client: TestClient, seed_json: dict[str, Any]) -> None:
    client.app.state.settings.ollama_url = "http://127.0.0.1:9"  # type: ignore[attr-defined]
    mid, aid = _setup(client, seed_json)
    res = client.post(
        "/api/resumes/tailor", json={"master_id": mid, "job_application_id": aid, "method": "llm"}
    )
    assert res.status_code == 424
    assert res.json()["error"] == "provider_unavailable"
    assert "ollama serve" in res.json()["detail"]["hint"]


def test_api_llm_proposal_can_be_saved_as_a_version(
    client: TestClient, seed_json: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api import tailor as tailor_api

    monkeypatch.setattr(
        tailor_api, "provider_from_settings", lambda _s: FakeProvider([json.dumps(_plan())])
    )
    mid, aid = _setup(client, seed_json)
    master_before = client.get(f"/api/master-resumes/{mid}").json()["structured_json"]
    res = client.post(
        "/api/resumes/tailor", json={"master_id": mid, "job_application_id": aid, "method": "llm"}
    )
    assert res.status_code == 200, res.text
    proposal = res.json()
    assert proposal["method"] == "llm" and proposal["model"] == "fake-1"
    assert proposal["prompt_version"] == tailor_service.prompt_version()
    assert len(proposal["edits"]) == 1 and len(proposal["rejected"]) == 1
    assert proposal["diff"]["stats"]["bullets_edited"] == 1

    saved = client.post(
        "/api/resumes/versions",
        json={
            "master_id": mid,
            "job_application_id": aid,
            "tailored_json": proposal["tailored_json"],
        },
    )
    assert saved.status_code == 201, saved.text
    # The master itself never changed.
    assert client.get(f"/api/master-resumes/{mid}").json()["structured_json"] == master_before


def test_api_needs_a_job_description(client: TestClient, seed_json: dict[str, Any]) -> None:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    res = client.post("/api/resumes/tailor", json={"master_id": mid, "method": "keywords"})
    assert res.status_code == 422
