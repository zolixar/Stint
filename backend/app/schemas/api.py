"""Request/response DTOs for the REST API."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.models.job_application import ApplicationStatus
from app.schemas.diff import DiffStats
from app.schemas.resume import ResumeDocument

HttpUrl = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=2000, pattern=r"^(?i:https?)://\S+$"),
]


class MasterResumeCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=200)
    structured_json: ResumeDocument


class MasterResumeUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str | None = Field(default=None, min_length=1, max_length=200)
    structured_json: ResumeDocument | None = None

    @model_validator(mode="after")
    def _reject_nulls(self) -> MasterResumeUpdate:
        for field in ("name", "structured_json"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class MasterResumeSummary(BaseModel):
    id: int
    name: str
    sample: bool = Field(description="Part of the sample data")
    bullet_count: int
    created_at: datetime
    updated_at: datetime


class MasterResumeRead(BaseModel):
    id: int
    name: str
    sample: bool = Field(description="Part of the sample data")
    structured_json: ResumeDocument
    created_at: datetime
    updated_at: datetime


class ImportedResume(BaseModel):
    resume: dict[str, Any] = Field(
        description="Shaped like a resume document but not checked yet: required fields the PDF "
        "doesn't show are empty."
    )
    unplaced: list[str] = Field(description="Lines that didn't fit any section")
    pages: int


class VersionCreate(BaseModel):
    master_id: int
    job_application_id: int | None = None
    tailored_json: ResumeDocument | None = Field(
        default=None,
        description="Tailored content. Omit to snapshot the master unchanged. It must pass the "
        "tailoring guardrails (only existing entries/bullets, minimal edits).",
    )


class TailoringPreviewRequest(BaseModel):
    master_id: int
    tailored_json: ResumeDocument


class VersionRead(BaseModel):
    id: int
    master_id: int
    job_application_id: int | None
    tailored_json: dict[str, Any]
    diff_stats: DiffStats | None
    compiled_pdf_path: str | None
    pdf_sha256: str | None
    has_ats_report: bool
    ats_passed: bool | None
    ats_problems: int | None = Field(description="Problems and warnings in its last text check")
    created_at: datetime


class CompileResponse(BaseModel):
    version_id: int
    pdf_sha256: str
    page_count: int
    duration_ms: int
    pdf_url: str


class ATSTestRequest(BaseModel):
    jd_text: str | None = Field(
        default=None,
        max_length=200_000,
        description="Job description to measure keyword coverage against. Overrides the "
        "linked application's archived_jd_markdown.",
    )


class SampleRead(BaseModel):
    """What removing the sample data would do, so it can be said before it happens."""

    applications: int
    resumes: int
    versions: int = Field(description="Every version made from a sample resume")
    versions_for_own_jobs: int = Field(description="Those of them that were made for your own jobs")
    own_versions_unlinked: int = Field(
        description="Versions of your own resumes that lose their link to a sample job"
    )


class WorkspaceRead(BaseModel):
    """What there is so far, so the app can show a new user where to start."""

    resumes: int
    applications: int
    versions: int
    sample: bool = Field(description="Whether the sample data is loaded")
    sample_data: SampleRead | None = Field(description="What there is of it")
    data_dir: str = Field(description="The folder everything is kept in")


class ToolStatusRead(BaseModel):
    name: str
    available: bool
    path: str | None
    version: str | None
    required_for: str
    install_hint: str


class ErrorBody(BaseModel):
    error: str
    message: str
    detail: dict[str, Any] = Field(default_factory=dict)


class ApplicationCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    company: str = Field(min_length=1, max_length=200)
    role: str = Field(min_length=1, max_length=200)
    status: ApplicationStatus = ApplicationStatus.SAVED
    job_url: HttpUrl | None = None
    archived_jd_markdown: str | None = Field(default=None, max_length=200_000)
    applied_at: AwareDatetime | None = None
    next_follow_up_at: AwareDatetime | None = None


class ApplicationUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    company: str | None = Field(default=None, min_length=1, max_length=200)
    role: str | None = Field(default=None, min_length=1, max_length=200)
    status: ApplicationStatus | None = None
    job_url: HttpUrl | None = None
    archived_jd_markdown: str | None = Field(default=None, max_length=200_000)
    applied_at: AwareDatetime | None = None
    next_follow_up_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def _reject_non_nullable_nulls(self) -> ApplicationUpdate:
        for field in ("company", "role", "status"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class GhostRead(BaseModel):
    level: Literal["none", "watch", "likely"]
    days_listed: int | None
    reasons: list[str]


class ListingRequest(BaseModel):
    url: HttpUrl


class ListingRead(BaseModel):
    """A job page, read to fill in a new application. Whatever it doesn't say is null."""

    company: str | None
    role: str | None
    description: str | None


class SnapshotRequest(BaseModel):
    url: str | None = Field(
        default=None, max_length=2000, description="Defaults to the application's job_url"
    )
    use_as_description: bool | None = Field(
        default=None,
        description="Save the extracted text as the archived job description. Defaults to "
        "true when the application has none yet.",
    )


class SnapshotRead(BaseModel):
    id: int
    url: str
    final_url: str
    http_status: int
    fetched_at: datetime
    title: str | None
    content_sha256: str | None
    listing_state: Literal["open", "closed", "unknown"]
    closed_reason: str | None
    date_posted: datetime | None
    valid_through: datetime | None
    has_text: bool


class ApplicationRead(BaseModel):
    id: int
    sample: bool = Field(description="Part of the sample data")
    company: str
    role: str
    status: ApplicationStatus
    job_url: str | None
    archived_jd_markdown: str | None
    jd_first_seen_at: datetime | None
    repost_count: int
    applied_at: datetime | None
    last_email_at: datetime | None
    next_follow_up_at: datetime | None
    created_at: datetime
    updated_at: datetime
    version_count: int
    listing_state: Literal["open", "closed", "unknown"] | None
    ghost: GhostRead


class RepoMatchRead(BaseModel):
    name: str
    url: str
    description: str | None
    stars: int
    pushed_at: datetime
    languages: list[str]
    score: float
    matched: list[str]
    reasons: list[str]


class GitHubMatchesRead(BaseModel):
    username: str
    fetched_at: datetime
    cached: bool
    jd_keywords: list[str]
    matches: list[RepoMatchRead]
