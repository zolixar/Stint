from __future__ import annotations

from typing import Annotated

import httpx
from fastapi import Depends, HTTPException, Request, status
from sqlmodel import Session, SQLModel, col, select

from app.config import Settings
from app.db import get_session
from app.models import MasterResume
from app.services.tailoring_choice import TailoringChoice

PDF_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    # Stint shows PDFs in a frame of its own pages; no other site may.
    "Content-Security-Policy": "frame-ancestors 'self' http://localhost:* http://127.0.0.1:* "
    "tauri://localhost",
}


def get_app_settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def get_transport(request: Request) -> httpx.BaseTransport | None:
    """Tests swap in a mock transport; in normal use this is None (real network)."""
    transport: httpx.BaseTransport | None = getattr(request.app.state, "http_transport", None)
    return transport


def get_tailoring(request: Request) -> TailoringChoice:
    choice: TailoringChoice = request.app.state.tailoring
    return choice


SessionDep = Annotated[Session, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_app_settings)]
TransportDep = Annotated[httpx.BaseTransport | None, Depends(get_transport)]
TailoringDep = Annotated[TailoringChoice, Depends(get_tailoring)]


def etag_matches(header_value: str | None, etag: str) -> bool:
    if not header_value:
        return False
    for part in header_value.split(","):
        token = part.strip()
        if token == "*":
            return True
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == etag:
            return True
    return False


def get_or_404[T: SQLModel](session: Session, model: type[T], row_id: int, name: str) -> T:
    row = session.get(model, row_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{name} {row_id} not found")
    return row


def first_master(session: Session) -> MasterResume | None:
    """The master to use when none was named: the oldest one."""
    return session.exec(select(MasterResume).order_by(col(MasterResume.id))).first()
