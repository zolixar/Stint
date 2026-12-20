from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import Column
from sqlmodel import Field, SQLModel

from app.models.base import StrEnumType, utc_column, utcnow
from app.models.job_application import ApplicationStatus


class StatusSource(StrEnum):
    MANUAL = "manual"
    EMAIL = "email"


class StatusEvent(SQLModel, table=True):
    """One step in an application's history. The application row only holds the current
    status, which can't tell a rejection after an interview from one that came straight away."""

    __tablename__ = "status_event"

    id: int | None = Field(default=None, primary_key=True)
    job_application_id: int = Field(foreign_key="job_application.id", index=True)
    from_status: ApplicationStatus | None = Field(
        default=None, sa_column=Column(StrEnumType(ApplicationStatus), nullable=True)
    )
    """None when the application was created, or when an email only adds evidence."""
    to_status: ApplicationStatus = Field(
        sa_column=Column(StrEnumType(ApplicationStatus), nullable=False)
    )
    source: StatusSource = Field(sa_column=Column(StrEnumType(StatusSource, 16), nullable=False))
    changed_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
    """When it happened: the email's received date, or when you changed it by hand."""
