"""Shape of the interview brief."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

Coverage = Literal["shown", "cut", "missing"]
Source = Literal["built_version", "draft_version", "full_resume"]
"""What the brief was compared with. Which file the user really sent isn't recorded, so none of
these says it was."""


class EvidenceRead(BaseModel):
    where: str
    """A label to show: "summary", "headline", "bullet", "project", "job title", "volunteer role",
    "field of study", "skills", "project tech" or "courses"."""
    ref: str  # the id of that line in the resume
    text: str


class RequirementRead(BaseModel):
    keyword: str
    coverage: Coverage
    evidence: list[EvidenceRead]  # from the version if shown, from the master if cut


class TimelineRead(BaseModel):
    received_at: datetime
    subject: str
    detected_status: str | None


class BriefRead(BaseModel):
    application_id: int
    company: str
    role: str
    status: str
    applied_at: datetime | None
    source: Source | None
    version_id: int | None
    version_created_at: datetime | None
    master_id: int | None
    master_name: str | None
    version_pdf_sha256: str | None
    jd_markdown: str | None
    requirements: list[RequirementRead]
    timeline: list[TimelineRead]
    notes: list[str]
    pdf_url: str
