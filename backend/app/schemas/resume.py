"""The verified Master Resume schema.

Every bullet carries a stable ``id``. Tailoring (Phase 3) may only select, reorder and
minimally edit bullets by id, so "never invent content" is checkable: a tailored resume
that references an id absent from the master is rejected.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Id = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9._-]{0,63}$")]
YearMonth = Annotated[str, StringConstraints(pattern=r"^\d{4}(-(0[1-9]|1[0-2]))?$")]
NonEmpty = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
Summary = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
Url = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=2000, pattern=r"^(?i:https?)://\S+$"),
]
Email = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$"),
]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Bullet(StrictModel):
    id: Id
    text: NonEmpty
    tags: list[NonEmpty] = Field(default_factory=list)


class Profile(StrictModel):
    network: NonEmpty
    username: NonEmpty
    url: Url


class Basics(StrictModel):
    name: NonEmpty
    label: NonEmpty | None = None
    email: Email
    phone: NonEmpty | None = None
    location: NonEmpty | None = None
    url: Url | None = None
    summary: Summary | None = None
    profiles: list[Profile] = Field(default_factory=list)


class Experience(StrictModel):
    id: Id
    company: NonEmpty
    position: NonEmpty
    location: NonEmpty | None = None
    url: Url | None = None
    start_date: YearMonth
    end_date: YearMonth | None = None
    highlights: list[Bullet] = Field(default_factory=list)


class Education(StrictModel):
    id: Id
    institution: NonEmpty
    area: NonEmpty
    study_type: NonEmpty
    location: NonEmpty | None = None
    start_date: YearMonth | None = None
    end_date: YearMonth | None = None
    score: NonEmpty | None = None
    courses: list[NonEmpty] = Field(default_factory=list)


class Project(StrictModel):
    id: Id
    name: NonEmpty
    description: NonEmpty | None = None
    url: Url | None = None
    start_date: YearMonth | None = None
    end_date: YearMonth | None = None
    keywords: list[NonEmpty] = Field(default_factory=list)
    highlights: list[Bullet] = Field(default_factory=list)


class Volunteering(StrictModel):
    id: Id
    organization: NonEmpty
    position: NonEmpty
    location: NonEmpty | None = None
    url: Url | None = None
    start_date: YearMonth
    end_date: YearMonth | None = None
    highlights: list[Bullet] = Field(default_factory=list)


class SkillGroup(StrictModel):
    id: Id
    name: NonEmpty
    keywords: list[NonEmpty] = Field(min_length=1)


class ResumeDocument(StrictModel):
    schema_version: Literal[1] = 1
    basics: Basics
    experience: list[Experience] = Field(default_factory=list)
    projects: list[Project] = Field(default_factory=list)
    education: list[Education] = Field(default_factory=list)
    volunteering: list[Volunteering] = Field(default_factory=list)
    skills: list[SkillGroup] = Field(default_factory=list)

    @model_validator(mode="after")
    def _ids_are_unique(self) -> ResumeDocument:
        seen: set[str] = set()
        dupes: set[str] = set()
        for item_id in self.all_ids():
            (dupes if item_id in seen else seen).add(item_id)
        if dupes:
            raise ValueError(f"duplicate ids: {', '.join(sorted(dupes))}")
        return self

    def all_ids(self) -> Iterator[str]:
        for section in (
            self.experience,
            self.projects,
            self.education,
            self.volunteering,
            self.skills,
        ):
            for item in section:
                yield item.id
        for _, bullet in self.iter_bullets():
            yield bullet.id

    def iter_bullets(self) -> Iterator[tuple[str, Bullet]]:
        """Yield ``(parent_id, bullet)`` in document order."""
        for job in self.experience:
            for bullet in job.highlights:
                yield job.id, bullet
        for project in self.projects:
            for bullet in project.highlights:
                yield project.id, bullet
        for role in self.volunteering:
            for bullet in role.highlights:
                yield role.id, bullet

    def keyword_vocabulary(self) -> set[str]:
        """Skill and project keywords the candidate has verified."""
        terms = {kw for group in self.skills for kw in group.keywords}
        terms.update(kw for project in self.projects for kw in project.keywords)
        return terms
