"""Shape of the deterministic ATS stress-test report. No LLM produces any of this."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel as _BaseModel
from pydantic import ConfigDict, Field


class BaseModel(_BaseModel):
    # These are response-only models: every field is always present in the JSON, so the
    # OpenAPI schema (and the generated TypeScript) should mark defaulted fields required.
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


EngineName = Literal["pypdf", "pdfplumber", "pdftotext"]
MatchLevel = Literal["exact", "spacing_only", "missing"]
Severity = Literal["error", "warning", "info"]


class FieldCheck(BaseModel):
    field: str
    expected: str
    level: MatchLevel


class BulletCheck(BaseModel):
    id: str
    parent_id: str
    text: str
    level: MatchLevel
    best_overlap: float = Field(description="Longest contiguous overlap / bullet length, 0..1")


class BulletRecovery(BaseModel):
    total: int
    exact: int
    spacing_only: int
    missing: int
    ratio: float = Field(description="(exact + spacing_only) / total")
    checks: list[BulletCheck]


class ReadingOrder(BaseModel):
    in_order: bool
    out_of_order_ids: list[str]


class GlyphIssue(BaseModel):
    kind: Literal["cid", "private_use", "ligature", "replacement_char", "control_char"]
    count: int
    sample: str


class KeywordCoverage(BaseModel):
    jd_source: Literal["job_application", "request"]
    jd_keywords: list[str]
    matched: list[str]
    missing: list[str]
    ratio: float | None


class EngineResult(BaseModel):
    engine: EngineName
    status: Literal["ok", "skipped", "error"]
    detail: str | None = None
    raw_text: str = ""
    char_count: int = 0
    contact: list[FieldCheck] = Field(default_factory=list)
    bullets: BulletRecovery | None = None
    reading_order: ReadingOrder | None = None
    glyph_issues: list[GlyphIssue] = Field(default_factory=list)
    keyword_coverage: KeywordCoverage | None = None


class FontInfo(BaseModel):
    name: str
    subtype: str
    embedded: bool
    has_to_unicode: bool


class Flag(BaseModel):
    severity: Severity
    code: str
    message: str
    engines: list[EngineName] = Field(default_factory=list)


class ATSReport(BaseModel):
    generated_at: datetime
    pdf_sha256: str
    page_count: int
    fonts: list[FontInfo]
    engines: list[EngineResult]
    flags: list[Flag]
    passed: bool = Field(description="True when no error-severity flags were raised")
