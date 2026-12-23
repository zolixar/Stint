"""LLM providers behind one small interface. Ollama (local) is the default.

A provider only has to turn (system prompt, user prompt, JSON schema) into a JSON string.
Everything that matters for correctness (parsing, id checks, guardrails) happens after.
"""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, Protocol
from urllib.parse import urlsplit

import httpx

from app.config import Settings
from app.errors import StintError


class ProviderUnavailable(StintError):
    """The provider can't be reached or isn't set up. Carries an actionable hint."""

    code = "provider_unavailable"
    status_code = 424

    def __init__(self, provider: str, message: str, hint: str) -> None:
        super().__init__(f"{message} {hint}", {"provider": provider, "hint": hint})


class ProviderError(StintError):
    """The provider answered, but not with something usable."""

    code = "provider_error"
    status_code = 502


class LLMProvider(Protocol):
    name: str
    model: str

    def complete_json(self, system: str, user: str, schema: dict[str, Any]) -> str: ...


@dataclass
class OllamaProvider:
    base_url: str
    model: str
    timeout_s: float
    transport: httpx.BaseTransport | None = None
    name: str = "ollama"

    def _client(self) -> httpx.Client:
        return httpx.Client(
            base_url=self.base_url, timeout=self.timeout_s, transport=self.transport
        )

    def complete_json(self, system: str, user: str, schema: dict[str, Any]) -> str:
        body = {
            "model": self.model,
            "stream": False,
            "format": schema,  # Ollama constrains decoding to this JSON schema
            "options": {"temperature": 0, "seed": 7},
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
        }
        try:
            with self._client() as client:
                res = client.post("/api/chat", json=body)
        except httpx.ConnectError as exc:
            raise ProviderUnavailable(
                "ollama",
                f"Ollama isn't running at {self.base_url}.",
                "Install it with `brew install ollama`, start it with `ollama serve`, then "
                f"`ollama pull {self.model}`.",
            ) from exc
        except httpx.TimeoutException as exc:
            raise ProviderError(f"Ollama took longer than {self.timeout_s:.0f}s") from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise ProviderError(f"Ollama request failed: {exc}") from exc
        if res.status_code == 404:
            raise ProviderUnavailable(
                "ollama",
                f"Ollama doesn't have the model {self.model!r}.",
                f"Download it with `ollama pull {self.model}`, or set STINT_OLLAMA_MODEL.",
            )
        if res.is_error:
            raise ProviderError(f"Ollama returned {res.status_code}: {res.text[:300]}")
        try:
            payload = res.json()
        except json.JSONDecodeError as exc:
            raise ProviderError("Ollama returned non-JSON output") from exc
        message = payload.get("message") if isinstance(payload, dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise ProviderError("Ollama's reply had no message content")
        return content

    def is_reachable(self) -> bool:
        try:
            with self._client() as client:
                res = client.get("/api/tags", timeout=2)
            if not res.is_success:
                return False
            data = res.json()
            models = data.get("models") if isinstance(data, dict) else None
            if not isinstance(models, list):
                return True
            wanted = {self.model, f"{self.model}:latest"} if ":" not in self.model else {self.model}
            available = {
                name
                for m in models
                if isinstance(m, dict) and isinstance((name := m.get("name")), str)
            }
            return not available or bool(wanted & available)
        except (httpx.HTTPError, ValueError):
            return False


@dataclass
class OpenAICompatibleProvider:
    """OpenAI, or any OpenAI-compatible endpoint (Gemini offers one). Opt-in only."""

    base_url: str
    model: str
    api_key: str = field(repr=False)
    timeout_s: float
    transport: httpx.BaseTransport | None = None
    name: str = "openai"

    def complete_json(self, system: str, user: str, schema: dict[str, Any]) -> str:
        # Strict outputs require all fields, including nullable text and empty lists.
        plan = deepcopy(schema)
        for obj in (plan, *plan.get("$defs", {}).values()):
            if "properties" in obj:
                obj["required"] = list(obj["properties"])
                for prop in obj["properties"].values():
                    prop.pop("default", None)

        body = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "tailor_plan", "schema": plan, "strict": True},
            },
        }
        try:
            with httpx.Client(timeout=self.timeout_s, transport=self.transport) as client:
                res = client.post(
                    f"{self.base_url.rstrip('/')}/chat/completions",
                    json=body,
                    headers={"Authorization": f"Bearer {self.api_key}"},
                )
        except httpx.TimeoutException as exc:
            raise ProviderError(f"{self.name} took longer than {self.timeout_s:.0f}s") from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise ProviderUnavailable(
                self.name,
                f"Can't reach {urlsplit(self.base_url).hostname}.",
                "Check your internet connection.",
            ) from exc
        if res.status_code in (401, 403):
            raise ProviderUnavailable(
                self.name, "The API refused your key.", "Check it in Settings."
            )
        if res.is_error:
            # Upstream errors may echo request data, including credentials.
            if res.status_code == 429:
                raise ProviderError("API limit reached. Check your quota or try again later.")
            raise ProviderError(
                f"API request failed (HTTP {res.status_code}). Check STINT_OPENAI_MODEL "
                "and STINT_OPENAI_BASE_URL."
            )
        try:
            content = res.json()["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
            raise ProviderError("Unexpected response shape") from exc
        if not isinstance(content, str):
            raise ProviderError("Reply had no text content")
        return content


def provider_from_settings(settings: Settings) -> LLMProvider | None:
    """The configured provider, or None when tailoring is set to keyword ranking only."""
    if settings.llm_provider == "ollama":
        return OllamaProvider(settings.ollama_url, settings.ollama_model, settings.llm_timeout_s)
    if settings.llm_provider == "openai":
        if settings.openai_api_key is None:
            raise ProviderUnavailable(
                "openai",
                "API tailoring needs a key.",
                "Add yours in Settings.",
            )
        return OpenAICompatibleProvider(
            settings.openai_base_url,
            settings.openai_model,
            settings.openai_api_key.get_secret_value(),
            settings.llm_timeout_s,
        )
    return None
