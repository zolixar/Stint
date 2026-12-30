"""What the phone sees. Deliberately small: never the master resume, emails or settings."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from app.models import ApplicationStatus, StatusSource
from app.schemas.brief import Coverage


class PairRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    code: str = Field(min_length=1, max_length=200)
    device_name: str = Field(min_length=1, max_length=100)


class PairResponse(BaseModel):
    token: str
    device_id: int


class MobileDocument(BaseModel):
    sha256: str
    name: str
    kind: Literal["compiled", "folder"]
    """compiled: built by Stint. folder: an exported PDF found in a watched folder."""
    size_bytes: int
    created_at: datetime


class MobileHistoryItem(BaseModel):
    to_status: ApplicationStatus
    source: StatusSource
    changed_at: datetime


class MobileTalkingPoint(BaseModel):
    keyword: str
    coverage: Coverage
    evidence: str | None
    """The first line of the resume that shows it. None when it is missing."""
    evidences: list[str] = Field(default_factory=list)
    """All lines of the resume that show it, up to a concise waiting-room list."""


class MobileBrief(BaseModel):
    points: list[MobileTalkingPoint]
    """Gaps first, then what was cut from the version that was sent, then what is on it."""
    notes: list[str]


class MobileApplication(BaseModel):
    id: int
    company: str
    role: str
    status: ApplicationStatus
    job_url: str | None
    description: str | None
    applied_at: datetime | None
    next_follow_up_at: datetime | None
    last_email_at: datetime | None
    updated_at: datetime
    documents: list[MobileDocument]
    """Newest first."""
    history: list[MobileHistoryItem]
    """Oldest first."""
    sample: bool
    """Made up, for looking around: the phone never sets a reminder for it."""
    brief: MobileBrief | None
    """Only while the application is at the interview stage."""


class SyncResponse(BaseModel):
    applications: list[MobileApplication]


class MobileUpdate(BaseModel):
    """A change made on the phone, possibly hours ago while it was offline."""

    model_config = ConfigDict(extra="forbid")

    changed_at: AwareDatetime
    status: ApplicationStatus | None = None
    expected_status: ApplicationStatus | None = None
    """The status the phone showed when you changed it. If it moved since, nothing is applied."""
    next_follow_up_at: AwareDatetime | None = None
    """Null clears the reminder; leave the field out to keep it."""

    @model_validator(mode="after")
    def _status_needs_expected(self) -> Self:
        if (self.status is None) != (self.expected_status is None):
            raise ValueError("send status and expected_status together")
        return self
