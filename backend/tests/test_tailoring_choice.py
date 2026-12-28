"""Choosing how to tailor from inside the app, with the API key in the keychain."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings
from app.main import create_app
from app.services.email.tokens import MemoryTokenStore, TokenStoreError
from app.services.llm import OpenAICompatibleProvider
from app.services.tailoring_choice import KEY_NAME, TailoringChoice
from tests.conftest import local_client
from tests.test_tailor import _plan, _setup

URL = "/api/system/tailoring"


def _answer(client: TestClient, response: httpx.Response | Exception) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if isinstance(response, Exception):
            raise response
        return response

    client.app.state.http_transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]
    return seen


def test_a_saved_key_works_at_once_and_after_a_restart(
    client: TestClient,
    settings: Settings,
    token_store: MemoryTokenStore,
    seed_json: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen = _answer(client, httpx.Response(200, json={"data": []}))
    res = client.put(URL, json={"provider": "openai", "api_key": " sk-test-123 "})
    assert res.status_code == 200, res.text
    assert res.json() == {
        "provider": "openai",
        "chosen": True,
        "ready": True,
        "ollama_model": settings.ollama_model,
        "openai_model": settings.openai_model,
        "openai_host": "api.openai.com",
        "openai_key": "app",
        "key_checked": True,
    }
    assert [str(r.url) for r in seen] == ["https://api.openai.com/v1/models"]
    assert seen[0].headers["authorization"] == "Bearer sk-test-123"
    assert token_store.load(KEY_NAME) == {"key": "sk-test-123"}
    saved = (settings.data_dir / "tailoring.json").read_text()
    assert "sk-test" not in saved and "sk-test" not in client.get(URL).text

    # A new run of Stint on the same data, with nothing in its settings file.
    fresh = Settings(data_dir=settings.data_dir, email_sync_interval_min=0)
    used: list[str] = []

    def answer(self: OpenAICompatibleProvider, *_: Any) -> str:
        used.append(self.api_key)
        return json.dumps(_plan())

    monkeypatch.setattr(OpenAICompatibleProvider, "complete_json", answer)
    with local_client(create_app(fresh, token_store)) as later:
        assert later.get(URL).json()["openai_key"] == "app"
        assert fresh.openai_api_key is None  # the keychain stays closed until it is needed
        mid, aid = _setup(later, seed_json)
        body = {"master_id": mid, "job_application_id": aid, "method": "llm"}
        proposal = later.post("/api/resumes/tailor", json=body)
        assert proposal.status_code == 200, proposal.text
    assert used == ["sk-test-123"]


def test_a_refused_key_is_not_saved(client: TestClient, token_store: MemoryTokenStore) -> None:
    _answer(client, httpx.Response(401, json={"error": "sk-wrong is wrong"}))
    res = client.put(URL, json={"provider": "openai", "api_key": "sk-wrong"})
    assert res.status_code == 422
    assert res.json()["error"] == "api_key_refused"
    assert "sk-wrong" not in res.text
    assert token_store.data == {}
    assert client.get(URL).json()["provider"] == "ollama"


@pytest.mark.parametrize(
    "answer", [httpx.ConnectError("offline"), httpx.Response(403), httpx.Response(500)]
)
def test_a_key_that_cannot_be_checked_is_saved_and_said_so(
    client: TestClient, token_store: MemoryTokenStore, answer: httpx.Response | Exception
) -> None:
    _answer(client, answer)
    res = client.put(URL, json={"provider": "openai", "api_key": "sk-limited"}).json()
    assert (res["ready"], res["key_checked"]) == (True, False)
    assert token_store.load(KEY_NAME) == {"key": "sk-limited"}


@pytest.mark.parametrize("key", ["", "   ", "two words", "sk-line\nbreak", "clé"])
def test_text_that_is_no_key_is_never_sent(client: TestClient, key: str) -> None:
    seen = _answer(client, httpx.Response(200))
    res = client.put(URL, json={"provider": "openai", "api_key": key})
    assert res.status_code == 422
    assert "API key" in res.json()["detail"]
    assert key.strip() == "" or key not in res.text
    assert seen == []


def test_removing_the_key_goes_back_to_the_settings_file(
    token_store: MemoryTokenStore, tmp_path: Any
) -> None:
    settings = Settings(
        data_dir=tmp_path / "data",
        email_sync_interval_min=0,
        openai_api_key=SecretStr("sk-from-file"),
    )
    with local_client(create_app(settings, token_store)) as client:
        assert client.get(URL).json()["openai_key"] == "settings"
        _answer(client, httpx.Response(200))
        client.put(URL, json={"provider": "openai", "api_key": "sk-from-app"})
        assert client.get(URL).json()["openai_key"] == "app"
        assert client.delete(f"{URL}/key").status_code == 204
        assert token_store.data == {}
        assert client.get(URL).json()["openai_key"] == "settings"
        assert settings.openai_api_key is not None
        assert settings.openai_api_key.get_secret_value() == "sk-from-file"


def test_an_unreadable_keychain_is_explained_and_the_choice_kept(
    client: TestClient, settings: Settings, seed_json: dict[str, Any]
) -> None:
    _answer(client, httpx.Response(200))
    client.put(URL, json={"provider": "openai", "api_key": "sk-test"})
    fresh = Settings(data_dir=settings.data_dir, email_sync_interval_min=0)
    with local_client(create_app(fresh, MemoryTokenStore())) as later:
        mid, aid = _setup(later, seed_json)
        body = {"master_id": mid, "job_application_id": aid}
        refused = later.post("/api/resumes/tailor", json={**body, "method": "llm"})
        assert refused.status_code == 424
        assert "keychain" in refused.json()["message"]
        assert later.post("/api/resumes/tailor", json=body).json()["method"] == "keywords"
        assert later.get(URL).json()["provider"] == "openai"


def test_a_locked_keychain_saves_nothing(
    client: TestClient, token_store: MemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    def locked(*_: Any) -> None:
        raise TokenStoreError("locked")

    monkeypatch.setattr(token_store, "save", locked)
    _answer(client, httpx.Response(200))
    res = client.put(URL, json={"provider": "openai", "api_key": "sk-test"})
    assert res.status_code == 503
    assert "keychain" in res.json()["message"]
    assert client.get(URL).json()["openai_key"] is None


def test_keyword_ranking_is_always_ready_and_remembered(
    client: TestClient, settings: Settings, token_store: MemoryTokenStore
) -> None:
    settings.ollama_url = "http://127.0.0.1:9"
    untouched = client.get(URL).json()
    assert (untouched["provider"], untouched["chosen"], untouched["ready"]) == (
        "ollama",
        False,
        False,
    )
    chosen = client.put(URL, json={"provider": "keywords"}).json()
    assert (chosen["chosen"], chosen["ready"]) == (True, True)
    fresh = Settings(data_dir=settings.data_dir, email_sync_interval_min=0)
    with local_client(create_app(fresh, token_store)) as later:
        body = later.get(URL).json()
        assert (body["provider"], body["chosen"]) == ("keywords", True)
    (settings.data_dir / "tailoring.json").write_text("{broken")
    fresh = Settings(data_dir=settings.data_dir, email_sync_interval_min=0)
    with local_client(create_app(fresh, token_store)) as later:
        assert later.get(URL).json()["provider"] == "ollama"


def test_ollama_without_the_model_is_not_ready(client: TestClient, settings: Settings) -> None:
    def ready(*names: str) -> bool:
        _answer(client, httpx.Response(200, json={"models": [{"name": n} for n in names]}))
        return bool(client.get(URL).json()["ready"])

    assert not ready()  # a fresh install
    assert not ready("mistral:7b")
    assert ready("mistral:7b", settings.ollama_model)


def test_a_key_that_cannot_be_removed_is_still_there(
    client: TestClient, token_store: MemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    _answer(client, httpx.Response(200))
    client.put(URL, json={"provider": "openai", "api_key": "sk-test"})

    def locked(*_: Any) -> None:
        raise TokenStoreError("locked")

    monkeypatch.setattr(token_store, "delete", locked)
    assert client.delete(f"{URL}/key").status_code == 503
    assert client.get(URL).json()["openai_key"] == "app"


def test_settings_in_use_do_not_change_underneath(
    settings: Settings, token_store: MemoryTokenStore
) -> None:
    choice = TailoringChoice(settings, token_store)
    settings.ensure_dirs()
    choice.choose("openai", "sk-test")
    used = choice.settings()
    choice.forget_key()
    choice.choose("keywords")
    assert used.llm_provider == "openai" and used.openai_api_key is not None
    assert choice.settings().openai_api_key is None
