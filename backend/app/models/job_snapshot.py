from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import Column
from sqlmodel import Field, SQLModel

from app.models.base import StrEnumType, utc_column, utcnow


class ListingState(StrEnum):
    OPEN = "open"
    CLOSED = "closed"
    UNKNOWN = "unknown"


class JobSnapshot(SQLModel, table=True):
    """One fetch of a job listing, kept on disk so a deleted posting never loses its text."""

    __tablename__ = "job_snapshot"

    id: int | None = Field(default=None, primary_key=True)
    job_application_id: int = Field(foreign_key="job_application.id", index=True)
    url: str
    final_url: str
    http_status: int
    fetched_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
    title: str | None = None
    content_sha256: str | None = Field(default=None, max_length=64, index=True)
    html_path: str | None = None
    """This and the next: see ``Settings.portable``."""
    markdown_path: str | None = None
    listing_state: ListingState = Field(
        default=ListingState.UNKNOWN, sa_column=Column(StrEnumType(ListingState), nullable=False)
    )
    closed_reason: str | None = None
    date_posted: datetime | None = Field(default=None, sa_column=utc_column(nullable=True))
    valid_through: datetime | None = Field(default=None, sa_column=utc_column(nullable=True))

    @property
    def has_text(self) -> bool:
        return bool(self.markdown_path)
