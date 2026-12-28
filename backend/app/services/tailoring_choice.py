"""How bullets get tailored, chosen in the app instead of in a settings file.

The choice sits next to the data. The API key goes to the system keychain, never to a file or
the database, and is read only when something needs it. Both win over ``STINT_LLM_PROVIDER``
and ``STINT_OPENAI_API_KEY``.
"""

from __future__ import annotations

import json
import threading
from typing import Any, Literal, get_args

import httpx
from pydantic import SecretStr

from app.config import Settings
from app.errors import StintError
from app.services.email.tokens import TokenStore, TokenStoreError
from app.services.io import atomic_write_text
from app.services.llm import ProviderUnavailable

Provider = Literal["ollama", "openai", "keywords"]
KeySource = Literal["app", "settings"]

KEY_NAME = "openai-api-key"
CHECK_TIMEOUT_S = 10.0


class KeyRefused(StintError):
    code = "api_key_refused"
    status_code = 422


class KeychainLocked(StintError):
    code = "keychain_unavailable"
    status_code = 503


class TailoringChoice:
    """Requests run on several threads, so every change is made whole under one lock, and
    tailoring works with a copy of the settings that can't change under it."""

    def __init__(self, settings: Settings, keys: TokenStore) -> None:
        self._lock = threading.RLock()
        self._settings = settings
        self._keys = keys
        self._file = settings.data_dir / "tailoring.json"
        self._key_from_settings = settings.openai_api_key
        saved = self._read()
        self._key_saved = saved.get("key_saved") is True
        self._key_loaded = False
        if saved.get("provider") in get_args(Provider):
            settings.llm_provider = saved["provider"]

    def _read(self) -> dict[str, Any]:
        try:
            saved = json.loads(self._file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return saved if isinstance(saved, dict) else {}

    def _write(self) -> None:
        saved = {"provider": self._settings.llm_provider, "key_saved": self._key_saved}
        atomic_write_text(self._file, json.dumps(saved))

    @property
    def key_source(self) -> KeySource | None:
        """Where the API key comes from, without opening the keychain."""
        if self._key_saved:
            return "app"
        return "settings" if self._settings.openai_api_key else None

    def settings(self) -> Settings:
        """A copy of the settings to tailor with, including a key saved in the app."""
        with self._lock:
            waiting = self._key_saved and not self._key_loaded
            if waiting and self._settings.llm_provider == "openai":
                self._load_key()
            return self._settings.model_copy()

    def _load_key(self) -> None:
        cause: TokenStoreError | None = None
        saved: dict[str, Any] = {}
        try:
            saved = self._keys.load(KEY_NAME) or {}
        except TokenStoreError as exc:
            cause = exc
        key = saved.get("key")
        if not isinstance(key, str) or not key:
            raise ProviderUnavailable(
                "openai",
                "Stint couldn't read your API key from the system keychain.",
                "Allow access if your computer asks, or save the key again in Settings.",
            ) from cause
        self._settings.openai_api_key = SecretStr(key)
        self._key_loaded = True

    def choose(self, provider: Provider, key: str | None = None) -> None:
        """Tailor with ``provider`` from now on, with a new API key if there is one."""
        with self._lock:
            if key:
                try:
                    self._keys.save(KEY_NAME, {"key": key})
                except TokenStoreError as exc:
                    raise KeychainLocked(
                        "The key couldn't be saved in the system keychain. Unlock it and try again."
                    ) from exc
                self._settings.openai_api_key = SecretStr(key)
                self._key_saved = self._key_loaded = True
            self._settings.llm_provider = provider
            self._write()

    def forget_key(self) -> None:
        with self._lock:
            try:
                self._keys.delete(KEY_NAME)
            except TokenStoreError as exc:
                raise KeychainLocked(
                    "The key couldn't be removed from the system keychain. Unlock it and try again."
                ) from exc
            self._settings.openai_api_key = self._key_from_settings
            self._key_saved = self._key_loaded = False
            self._write()


def check_key(
    settings: Settings, key: str, *, transport: httpx.BaseTransport | None = None
) -> bool:
    """Ask the API whether it knows this key, by listing its models: that costs nothing and
    sends nothing about you. True when it does, False when it couldn't be checked."""
    try:
        with httpx.Client(timeout=CHECK_TIMEOUT_S, transport=transport) as client:
            res = client.get(
                f"{settings.openai_base_url.rstrip('/')}/models",
                headers={"Authorization": f"Bearer {key}"},
            )
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        return False
    if res.status_code == 401:
        raise KeyRefused("The API doesn't know this key. Check that you copied all of it.")
    return res.is_success
