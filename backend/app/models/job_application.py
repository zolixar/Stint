from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import Column, false
from sqlmodel import Field, SQLModel

from app.models.base import StrEnumType, utc_column, utcnow


class ApplicationStatus(StrEnum):
    SAVED = "Saved"
    APPLIED = "Applied"
    OA = "OA"
    INTERVIEW = "Interview"
    OFFER = "Offer"
    REJECTED = "Rejected"
    GHOSTED = "Ghosted"


STAGE_RANK = {
    ApplicationStatus.SAVED: 0,
    ApplicationStatus.APPLIED: 1,
    ApplicationStatus.OA: 2,
    ApplicationStatus.INTERVIEW: 3,
    ApplicationStatus.OFFER: 4,
}
"""How far along each open stage is. Rejected and Ghosted aren't stages: they end one."""


class JobApplication(SQLModel, table=True):
    __tablename__ = "job_application"

    id: int | None = Field(default=None, primary_key=True)
    company: str = Field(max_length=200, index=True)
    role: str = Field(max_length=200)
    # Stored as plain text so adding a status never needs a table rebuild on SQLite.
    status: ApplicationStatus = Field(
        default=ApplicationStatus.SAVED,
        sa_column=Column(StrEnumType(ApplicationStatus), nullable=False, index=True),
    )
    job_url: str | None = None
    archived_jd_markdown: str | None = None
    jd_first_seen_at: datetime | None = Field(default=None, sa_column=utc_column(nullable=True))
    repost_count: int = 0
    applied_at: datetime | None = Field(default=None, sa_column=utc_column(nullable=True))
    last_email_at: datetime | None = Field(default=None, sa_column=utc_column(nullable=True))
    next_follow_up_at: datetime | None = Field(
        default=None, sa_column=utc_column(nullable=True, index=True)
    )
    sample: bool = Field(default=False, sa_column_kwargs={"server_default": false()})
    """Part of the sample data, which can be removed without touching anything else."""
    created_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
    updated_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
