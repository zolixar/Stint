from __future__ import annotations

from datetime import datetime
from pathlib import Path

from sqlalchemy import UniqueConstraint
from sqlmodel import Field, SQLModel

from app.models.base import utc_column, utcnow


class LibraryFile(SQLModel, table=True):
    """One distinct PDF seen in a watched folder. Every content change is a new row, and a
    copy is kept by hash, so overwriting a file never loses the version that was sent."""

    __tablename__ = "library_file"
    __table_args__ = (UniqueConstraint("source_path", "sha256", name="uq_library_file_source_sha"),)

    id: int | None = Field(default=None, primary_key=True)
    source_path: str = Field(index=True)
    sha256: str = Field(max_length=64, index=True)
    revision: int = 1
    """1 for the first content seen at this path, 2 for the next, and so on."""
    size_bytes: int
    page_count: int | None = None
    stored_path: str
    """See ``Settings.portable``."""
    first_seen_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
    resume_version_id: int | None = Field(default=None, foreign_key="resume_version.id", index=True)
    job_application_id: int | None = Field(
        default=None, foreign_key="job_application.id", index=True
    )
    match_reason: str | None = None

    @property
    def name(self) -> str:
        return Path(self.source_path).name
