from __future__ import annotations

from dataclasses import asdict
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.deps import SettingsDep
from app.schemas.api import ToolStatusRead
from app.services import toolchain

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


class TailoringStatus(BaseModel):
    provider: Literal["ollama", "openai", "keywords"]
    model: str | None
    api_host: str | None
    api_key_set: bool


@router.get("/tailoring")
def tailoring(settings: SettingsDep) -> TailoringStatus:
    """Report the configured provider without starting a model or contacting the API."""
    provider = settings.llm_provider
    model = settings.ollama_model if provider == "ollama" else None
    host = None
    if provider == "openai":
        model = settings.openai_model
        # Never return the complete URL, which may contain credentials or query parameters.
        host = urlsplit(settings.openai_base_url).hostname
    return TailoringStatus(
        provider=provider,
        model=model,
        api_host=host,
        api_key_set=provider == "openai" and settings.openai_api_key is not None,
    )


@router.get("/tools", response_model=list[ToolStatusRead])
def tools(settings: SettingsDep) -> list[ToolStatusRead]:
    """Which local binaries Stint can use, with install commands for the missing ones."""
    return [ToolStatusRead(**asdict(s)) for s in toolchain.all_statuses(settings)]
