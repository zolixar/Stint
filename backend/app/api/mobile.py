"""Managing phone access from this computer. The phone's own API is in ``app.mobile_app``."""

from __future__ import annotations

from datetime import datetime

import segno
from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel
from sqlmodel import col, select
from starlette.concurrency import run_in_threadpool

from app.api.deps import SessionDep
from app.models import MobileDevice
from app.services.mobile import MobileServer

router = APIRouter(prefix="/api/mobile", tags=["mobile"])


class DeviceRead(BaseModel):
    id: int
    name: str
    created_at: datetime
    last_seen_at: datetime | None


class MobileStatus(BaseModel):
    enabled: bool
    running: bool
    error: str | None
    port: int
    hosts: list[str]
    devices: list[DeviceRead]


class MobileSwitch(BaseModel):
    enabled: bool


class PairingRead(BaseModel):
    link: str
    expires_at: datetime
    qr: list[str]
    """The QR code as rows of 0 and 1, without the quiet zone around it."""


def _server(request: Request) -> MobileServer:
    server: MobileServer = request.app.state.mobile
    return server


def _status(session: SessionDep, server: MobileServer) -> MobileStatus:
    devices = session.exec(select(MobileDevice).order_by(col(MobileDevice.created_at))).all()
    return MobileStatus(
        enabled=server.enabled,
        running=server.running,
        error=server.error,
        port=server.port,
        hosts=server.hosts() if server.running else [],
        devices=[DeviceRead.model_validate(d, from_attributes=True) for d in devices],
    )


@router.get("", response_model=MobileStatus)
def mobile_status(request: Request, session: SessionDep) -> MobileStatus:
    return _status(session, _server(request))


@router.put("", response_model=MobileStatus)
async def switch(body: MobileSwitch, request: Request, session: SessionDep) -> MobileStatus:
    """Turn phone access on or off. The choice is remembered for the next start."""
    server = _server(request)
    await server.set_enabled(request.app.state.mobile_app, body.enabled)
    return await run_in_threadpool(_status, session, server)


@router.post("/pairing", response_model=PairingRead)
def new_pairing(request: Request) -> PairingRead:
    """A one-time code for one phone, valid for ten minutes. Replaces any earlier code."""
    server = _server(request)
    if not server.running:
        raise HTTPException(status.HTTP_409_CONFLICT, "Turn on phone access first.")
    try:
        pairing = server.new_pairing()
    except RuntimeError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    matrix = segno.make(pairing.link, error="m", micro=False).matrix
    return PairingRead(
        link=pairing.link,
        expires_at=pairing.expires_at,
        qr=["".join("1" if cell else "0" for cell in row) for row in matrix],
    )


@router.delete("/devices/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_device(device_id: int, session: SessionDep) -> Response:
    """Revoke a phone. It erases its copies the next time it tries to sync."""
    device = session.get(MobileDevice, device_id)
    if device is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"device {device_id} not found")
    session.delete(device)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
