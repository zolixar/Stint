from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter

from app.api.deps import SettingsDep
from app.schemas.api import ToolStatusRead
from app.services import toolchain

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/tools", response_model=list[ToolStatusRead])
def tools(settings: SettingsDep) -> list[ToolStatusRead]:
    """Which local binaries Stint can use, with install commands for the missing ones."""
    return [ToolStatusRead(**asdict(s)) for s in toolchain.all_statuses(settings)]
