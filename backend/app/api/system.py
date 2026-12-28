"""Stint itself: which tools it found, how it tailors, and the sample data."""

from __future__ import annotations

import re
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field, SecretStr

from app.api.deps import SessionDep, SettingsDep, TailoringDep, TransportDep
from app.config import Settings
from app.schemas.api import ToolStatusRead, WorkspaceRead
from app.services import toolchain
from app.services.llm import OllamaProvider
from app.services.sample import load_sample, read_workspace, remove_sample
from app.services.tailoring_choice import KeySource, Provider, TailoringChoice, check_key

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/tools", response_model=list[ToolStatusRead])
def tools(settings: SettingsDep) -> list[ToolStatusRead]:
    """Which local binaries Stint can use, with install commands for the missing ones."""
    return toolchain.all_statuses(settings)


# --------------------------------------------------------------------------- tailoring


class TailoringStatus(BaseModel):
    provider: Provider
    chosen: bool = Field(description="False while nobody has picked one and it is the default")
    ready: bool = Field(description="Whether that method can be used right now")
    ollama_model: str
    openai_model: str
    openai_host: str | None
    openai_key: KeySource | None = Field(
        description="Where the API key comes from. The key itself is never returned."
    )


class TailoringUpdate(BaseModel):
    provider: Provider
    api_key: SecretStr | None = Field(
        default=None, description="Saved in the system keychain. Only used with ``openai``."
    )


class TailoringSaved(TailoringStatus):
    key_checked: bool | None = Field(
        description="True when the API accepted the new key, false when it couldn't be asked, "
        "null when no key was sent"
    )


def _tailoring(
    settings: Settings, choice: TailoringChoice, transport: httpx.BaseTransport | None
) -> TailoringStatus:
    provider = settings.llm_provider
    ready = True
    if provider == "openai":
        ready = choice.key_source is not None
    elif provider == "ollama":
        local = OllamaProvider(settings.ollama_url, settings.ollama_model, 2, transport)
        ready = local.is_reachable()
    return TailoringStatus(
        provider=provider,
        chosen="llm_provider" in settings.model_fields_set,
        ready=ready,
        ollama_model=settings.ollama_model,
        openai_model=settings.openai_model,
        # Never the complete URL, which may contain credentials or query parameters.
        openai_host=urlsplit(settings.openai_base_url).hostname,
        openai_key=choice.key_source,
    )


@router.get("/tailoring")
def tailoring(
    settings: SettingsDep, choice: TailoringDep, transport: TransportDep
) -> TailoringStatus:
    """How bullets get tailored, without starting a model or contacting the API."""
    return _tailoring(settings, choice, transport)


@router.put("/tailoring")
def choose_tailoring(
    body: TailoringUpdate, settings: SettingsDep, choice: TailoringDep, transport: TransportDep
) -> TailoringSaved:
    """Choose how bullets get tailored. It takes effect at once and lasts across restarts."""
    checked: bool | None = None
    key = ""
    if body.provider == "openai":
        key = body.api_key.get_secret_value().strip() if body.api_key else ""
        if not key and choice.key_source is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Paste your API key first.")
        if key and not re.fullmatch(r"[!-~]+", key):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "This isn't an API key: it has spaces, line breaks or accented letters in it.",
            )
        if key:
            checked = check_key(settings, key, transport=transport)
    choice.choose(body.provider, key or None)
    now = _tailoring(settings, choice, transport)
    return TailoringSaved(**now.model_dump(), key_checked=checked)


@router.delete("/tailoring/key", status_code=status.HTTP_204_NO_CONTENT)
def forget_key(choice: TailoringDep) -> Response:
    """Remove the API key saved in the app. One set in ``.env`` is used again."""
    choice.forget_key()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --------------------------------------------------------------------------- first run


@router.get("/workspace")
def workspace(session: SessionDep, settings: SettingsDep) -> WorkspaceRead:
    """How much there is so far, so the app can show a new user where to start."""
    return read_workspace(session, settings)


@router.post("/sample", status_code=status.HTTP_201_CREATED)
def add_sample(session: SessionDep, settings: SettingsDep) -> WorkspaceRead:
    """Fill an empty Stint with a made-up person's resume and applications to look around in."""
    load_sample(session, settings)
    return read_workspace(session, settings)


@router.delete("/sample")
def delete_sample(session: SessionDep, settings: SettingsDep) -> WorkspaceRead:
    """Remove the sample data. Anything you added yourself stays."""
    remove_sample(session, settings)
    return read_workspace(session, settings)
