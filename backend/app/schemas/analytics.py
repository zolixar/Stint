"""Shape of the analytics page. Every figure is a count of the applications listed with it."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from app.models.job_application import ApplicationStatus

Outcome = Literal["replied", "waiting", "no_reply"]
ResumeKind = Literal["tailored", "as_is", "none"]


class FunnelRead(BaseModel):
    # Each step is contained in the one before it.
    sent: int
    replied: int
    advanced: int
    interviewed: int
    offers: int


class ResumeGroupRead(BaseModel):
    kind: ResumeKind
    master_id: int | None
    master_name: str | None
    funnel: FunnelRead


class WeekRead(BaseModel):
    starts_on: date
    sent: int
    replied: int


class SentRead(BaseModel):
    application_id: int
    sample: bool
    company: str
    role: str
    status: ApplicationStatus
    applied_at: datetime
    furthest: ApplicationStatus
    outcome: Outcome
    days_to_reply: int | None
    version_id: int | None
    master_id: int | None
    master_name: str | None
    resume_kind: ResumeKind


class AnalyticsRead(BaseModel):
    funnel: FunnelRead
    waiting: int
    no_reply: int
    median_days_to_reply: float | None
    reply_times_known: int
    reply_window_days: int
    sample_applications: int
    """How many of the counted ones are part of the sample data."""
    by_resume: list[ResumeGroupRead]
    weeks: list[WeekRead]
    applications: list[SentRead]
