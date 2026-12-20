from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import Column, UniqueConstraint
from sqlmodel import Field, SQLModel

from app.models.base import StrEnumType, utc_column


class EmailProvider(StrEnum):
    GMAIL = "gmail"
    OUTLOOK = "outlook"


class EmailEvent(SQLModel, table=True):
    """A recruiting email (metadata only) and the application it was linked to."""

    __tablename__ = "email_event"
    __table_args__ = (
        UniqueConstraint("provider", "provider_message_id", name="uq_email_event_provider_msg"),
    )

    id: int | None = Field(default=None, primary_key=True)
    job_application_id: int | None = Field(
        default=None, foreign_key="job_application.id", index=True
    )
    provider: EmailProvider = Field(
        sa_column=Column(StrEnumType(EmailProvider, 16), nullable=False)
    )
    provider_message_id: str = Field(max_length=255)
    sender: str = Field(max_length=320)
    subject: str = Field(max_length=998)
    detected_status: str | None = Field(default=None, max_length=20)
    received_at: datetime = Field(sa_column=utc_column(index=True))
    classification_reason: str | None = Field(default=None, max_length=300)
    match_reason: str | None = Field(default=None, max_length=300)
