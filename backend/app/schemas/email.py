"""Shapes for mail sync."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel


class ChangeRead(BaseModel):
    application_id: int
    company: str
    from_status: str
    to_status: str
    subject: str
    received_at: datetime


class SyncReportRead(BaseModel):
    provider: str
    scanned: int
    relevant: int
    already_seen: int
    changes: list[ChangeRead]
    unmatched: int
    error: str | None = None


def new_report(provider: str, *, already_seen: int = 0, error: str | None = None) -> SyncReportRead:
    return SyncReportRead(
        provider=provider,
        scanned=already_seen,
        relevant=0,
        already_seen=already_seen,
        changes=[],
        unmatched=0,
        error=error,
    )


class EmailEventRead(BaseModel):
    id: int
    job_application_id: int | None
    provider: str
    sender: str
    subject: str
    detected_status: str | None
    received_at: datetime
    classification_reason: str | None
    match_reason: str | None
