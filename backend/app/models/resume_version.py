from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlmodel import Field, SQLModel

from app.models.base import json_column, utc_column, utcnow


class ResumeVersion(SQLModel, table=True):
    """An immutable snapshot of resume content, optionally tied to one application."""

    __tablename__ = "resume_version"

    id: int | None = Field(default=None, primary_key=True)
    master_id: int = Field(foreign_key="master_resume.id", index=True)
    job_application_id: int | None = Field(
        default=None, foreign_key="job_application.id", index=True
    )
    tailored_json: dict[str, Any] = Field(sa_column=json_column(nullable=False))
    diff_summary: dict[str, Any] | None = Field(default=None, sa_column=json_column(nullable=True))
    compiled_pdf_path: str | None = None
    """See ``Settings.portable``."""
    pdf_sha256: str | None = Field(default=None, max_length=64, index=True)
    ats_score_json: dict[str, Any] | None = Field(
        default=None, sa_column=json_column(nullable=True)
    )
    created_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
