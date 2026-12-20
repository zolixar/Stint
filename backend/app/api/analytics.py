"""Response rates and the conversion funnel."""

from __future__ import annotations

from dataclasses import asdict
from datetime import date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlmodel import select

from app.api.deps import SessionDep
from app.models import (
    ApplicationStatus,
    JobApplication,
    MasterResume,
    ResumeVersion,
    StatusEvent,
    utcnow,
)
from app.services.analytics import build_analytics

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


class FunnelRead(BaseModel):
    sent: int
    replied: int
    advanced: int
    interviewed: int
    offers: int


class ResumeGroupRead(BaseModel):
    kind: Literal["tailored", "as_is", "none"]
    master_id: int | None
    master_name: str | None
    funnel: FunnelRead


class WeekRead(BaseModel):
    starts_on: date
    sent: int
    replied: int


class SentRead(BaseModel):
    application_id: int
    company: str
    role: str
    status: ApplicationStatus
    applied_at: datetime
    furthest: ApplicationStatus
    outcome: Literal["replied", "waiting", "no_reply"]
    days_to_reply: int | None
    version_id: int | None
    master_id: int | None
    master_name: str | None
    resume_kind: Literal["tailored", "as_is", "none"]


class AnalyticsRead(BaseModel):
    funnel: FunnelRead
    waiting: int
    no_reply: int
    median_days_to_reply: float | None
    reply_times_known: int
    reply_window_days: int
    by_resume: list[ResumeGroupRead]
    weeks: list[WeekRead]
    applications: list[SentRead]


@router.get("", response_model=AnalyticsRead)
def get_analytics(
    session: SessionDep, days: Annotated[int | None, Query(ge=1, le=3650)] = None
) -> AnalyticsRead:
    """Counts over applications sent in the last `days` (all of them when omitted)."""
    result = build_analytics(
        session.exec(select(JobApplication)).all(),
        session.exec(select(StatusEvent)).all(),
        session.exec(select(ResumeVersion)).all(),
        session.exec(select(MasterResume)).all(),
        utcnow(),
        days,
    )
    return AnalyticsRead.model_validate(asdict(result))
