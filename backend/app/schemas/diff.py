"""A tailored version compared with the master it came from, ready for a side-by-side view."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

from app.schemas.resume import ResumeDocument

SectionName = Literal["experience", "projects", "education", "volunteering", "skills"]

ViolationCode = Literal[
    "unknown_id",
    "wrong_section",
    "parent_changed",
    "fact_changed",
    "new_item",
    "duplicate_item",
    "new_number",
    "new_term",
    "buzzword",
    "rewrite_too_large",
    "too_long",
]


class Violation(BaseModel):
    code: ViolationCode
    path: str
    message: str


class FieldDiff(BaseModel):
    field: str
    status: Literal["unchanged", "edited", "removed"]
    before: str | None
    after: str | None


class BulletDiff(BaseModel):
    id: str
    status: Literal["unchanged", "edited", "removed"]
    moved: bool
    from_index: int
    to_index: int | None
    before: str
    after: str | None


class ItemDiff(BaseModel):
    """A keyword, course or profile: these can only be kept, dropped or reordered."""

    value: str
    status: Literal["kept", "removed"]
    moved: bool


class EntryDiff(BaseModel):
    section: SectionName
    id: str
    title: str
    status: Literal["kept", "removed"]
    moved: bool
    from_index: int
    to_index: int | None
    bullets: list[BulletDiff]
    items: list[ItemDiff]


class DiffStats(BaseModel):
    bullets_unchanged: int
    bullets_edited: int
    bullets_moved: int
    bullets_removed: int
    entries_moved: int
    entries_removed: int

    @property
    def is_identical(self) -> bool:
        return not (
            self.bullets_edited
            or self.bullets_moved
            or self.bullets_removed
            or self.entries_moved
            or self.entries_removed
        )


class ResumeDiff(BaseModel):
    base: ResumeDocument
    """The master exactly as it was when the version was made."""
    basics: list[FieldDiff]
    profiles: list[ItemDiff]
    entries: list[EntryDiff]
    stats: DiffStats


class TailoringPreview(BaseModel):
    violations: list[Violation]
    diff: ResumeDiff | None
