"""Where OAuth tokens live: the OS keychain (macOS Keychain, Windows Credential Manager,
Secret Service on Linux). Never in the database, never in a plain file."""

from __future__ import annotations

import json
from typing import Any, Protocol

import keyring
from keyring.errors import KeyringError, NoKeyringError, PasswordDeleteError

SERVICE = "stint-mail"


class TokenStore(Protocol):
    def load(self, provider: str) -> dict[str, Any] | None: ...
    def save(self, provider: str, data: dict[str, Any]) -> None: ...
    def delete(self, provider: str) -> None: ...


class TokenStoreError(RuntimeError):
    """The keychain is locked or refused access. That isn't the same as holding nothing."""


class KeyringTokenStore:
    def load(self, provider: str) -> dict[str, Any] | None:
        try:
            raw = keyring.get_password(SERVICE, provider)
        except NoKeyringError:
            return None  # this computer has no keychain, so nothing was ever saved
        except KeyringError as exc:
            raise TokenStoreError(
                "The system keychain couldn't be opened. Unlock it and try again."
            ) from exc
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
        try:
            keyring.delete_password(SERVICE, provider)
        except (NoKeyringError, PasswordDeleteError):
            # Most keychains say this when there is nothing to delete, some when they refuse.
            if self.load(provider) is None:
                return
            raise TokenStoreError(
                f"Could not remove {provider} from the system keychain."
            ) from None
        except KeyringError as exc:
            raise TokenStoreError(
                f"Could not remove {provider} from the system keychain. Unlock it and try again."
            ) from exc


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
