"""Tailoring: what a model may propose, and what the user is shown for approval."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.diff import ResumeDiff, Violation

# --------------------------------------------------------------------------- model output
# The plan references the master by id. It carries no dates, titles, companies or new
# bullets, so a model physically cannot express most kinds of invention.


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PlanBullet(_Strict):
    id: str
    text: str | None = Field(
        default=None, description="Reworded text, or null to keep the master wording"
    )
    reason: str | None = Field(default=None, description="Why it was reworded")


class PlanEntry(_Strict):
    id: str
    bullets: list[PlanBullet] = Field(default_factory=list)


class PlanSkillGroup(_Strict):
    id: str
    keywords: list[str]


class TailorPlan(_Strict):
    summary: str | None = Field(default=None, description="Reworded summary, or null to keep it")
    experience: list[PlanEntry]
    projects: list[PlanEntry] = Field(default_factory=list)
    skills: list[PlanSkillGroup] = Field(default_factory=list)


# --------------------------------------------------------------------------- API


class TailorRequest(BaseModel):
    master_id: int
    job_application_id: int | None = None
    jd_text: str | None = Field(
        default=None,
        max_length=200_000,
        description="Job description. Defaults to the application's archived copy.",
    )
    method: Literal["auto", "llm", "keywords"] = Field(
        default="auto",
        description="llm: the configured model. keywords: deterministic ranking only. "
        "auto: the model if it is reachable, otherwise keywords.",
    )


class ProposedEdit(BaseModel):
    path: str
    bullet_id: str | None
    before: str
    after: str
    reason: str | None


class RejectedChange(BaseModel):
    path: str
    proposed: str
    violations: list[Violation]


class TailorProposal(BaseModel):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    method: Literal["llm", "keywords"]
    provider: str
    model: str | None
    prompt_version: str | None
    fallback_reason: str | None = Field(
        default=None, description="Why auto mode fell back to keyword ranking"
    )
    tailored_json: dict[str, Any]
    diff: ResumeDiff
    edits: list[ProposedEdit]
    rejected: list[RejectedChange]
    ignored_ids: list[str] = Field(description="Ids the model returned that the master lacks")
    notes: list[str]
