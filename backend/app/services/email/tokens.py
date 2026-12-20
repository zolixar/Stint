"""Where OAuth tokens live: the OS keychain (macOS Keychain, Windows Credential Manager,
Secret Service on Linux). Never in the database, never in a plain file."""

from __future__ import annotations

import contextlib
import json
from typing import Any, Protocol

import keyring
from keyring.errors import KeyringError, PasswordDeleteError

SERVICE = "stint-mail"


class TokenStore(Protocol):
    def load(self, provider: str) -> dict[str, Any] | None: ...
    def save(self, provider: str, data: dict[str, Any]) -> None: ...
    def delete(self, provider: str) -> None: ...


class TokenStoreError(RuntimeError):
    pass


class KeyringTokenStore:
    def load(self, provider: str) -> dict[str, Any] | None:
        try:
            raw = keyring.get_password(SERVICE, provider)
        except KeyringError:
            return None
        if not raw:
            return None
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return None
        return data if isinstance(data, dict) else None

    def save(self, provider: str, data: dict[str, Any]) -> None:
        try:
            keyring.set_password(SERVICE, provider, json.dumps(data))
        except KeyringError as exc:
            raise TokenStoreError(
                f"Could not save {provider} tokens in the system keychain."
            ) from exc

    def delete(self, provider: str) -> None:
        with contextlib.suppress(PasswordDeleteError, KeyringError):
            keyring.delete_password(SERVICE, provider)


class MemoryTokenStore:
    """For tests."""

    def __init__(self) -> None:
        self.data: dict[str, dict[str, Any]] = {}

    def load(self, provider: str) -> dict[str, Any] | None:
        return self.data.get(provider)

    def save(self, provider: str, data: dict[str, Any]) -> None:
        self.data[provider] = dict(data)

    def delete(self, provider: str) -> None:
        self.data.pop(provider, None)
