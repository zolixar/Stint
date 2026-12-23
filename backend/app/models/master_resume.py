from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import false
from sqlmodel import Field, SQLModel

from app.models.base import json_column, utc_column, utcnow


class MasterResume(SQLModel, table=True):
    __tablename__ = "master_resume"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=200)
    structured_json: dict[str, Any] = Field(sa_column=json_column(nullable=False))
    """A validated ``app.schemas.resume.ResumeDocument`` dump. Never written by tailoring."""
    sample: bool = Field(default=False, sa_column_kwargs={"server_default": false()})
    """Part of the sample data, which can be removed without touching anything else."""
    created_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
    updated_at: datetime = Field(default_factory=utcnow, sa_column=utc_column())
