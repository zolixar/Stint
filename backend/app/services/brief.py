"""Interview prep brief: what they asked for, what you sent, and where the gaps are.

Built from records only, deterministically, every time it is opened: the archived job
description, the exact resume version linked to the application, and the master. A
requirement is "shown" if the sent resume backs it, "cut" if the master backs it but it
was tailored out (true experience you can still bring up), or "missing" if nothing you've
verified backs it (prepare an honest answer rather than a bluff).
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from app.models import EmailEvent, JobApplication, ResumeVersion
from app.schemas.resume import ResumeDocument
from app.services.ats import jd_keywords, normalize, term_pattern
from app.services.lexicon import normalize_tag

Coverage = Literal["shown", "cut", "missing"]


@dataclass
class Evidence:
    where: str  # "bullet", "skills" or "project tech"
    ref: str  # bullet id, skill group id or project id
    text: str


@dataclass
class Requirement:
    keyword: str
    coverage: Coverage
    evidence: list[Evidence] = field(default_factory=list)
    """Lines that back it: from the sent version if shown, from the master if cut."""


@dataclass
class TimelineItem:
    received_at: datetime
    subject: str
    detected_status: str | None


@dataclass
class Brief:
    application_id: int
    company: str
    role: str
    status: str
    applied_at: datetime | None
    version_id: int | None
    version_pdf_sha256: str | None
    jd_markdown: str | None
    requirements: list[Requirement]
    timeline: list[TimelineItem]
    notes: list[str]


def _evidence(doc: ResumeDocument, keyword: str) -> list[Evidence]:
    pattern = term_pattern(keyword)
    found: list[Evidence] = []
    if doc.basics.summary and pattern.search(normalize(doc.basics.summary, lower=False)):
        found.append(Evidence("summary", "basics.summary", doc.basics.summary))
    for _parent, bullet in doc.iter_bullets():
        tag_text = " ".join(f"{t} {normalize_tag(t)}" for t in bullet.tags)
        if (
            pattern.search(normalize(bullet.text, lower=False))
            or pattern.search(normalize(tag_text, lower=False))
            or keyword.lower() in (t.lower() for t in bullet.tags)
        ):
            found.append(Evidence("bullet", bullet.id, bullet.text))
    for group in doc.skills:
        if any(
            k.lower() == keyword.lower() or pattern.search(normalize(k, lower=False))
            for k in group.keywords
        ):
            found.append(Evidence("skills", group.id, f"{group.name}: {', '.join(group.keywords)}"))
    for project in doc.projects:
        if any(
            k.lower() == keyword.lower() or pattern.search(normalize(k, lower=False))
            for k in project.keywords
        ):
            found.append(
                Evidence(
                    "project tech", project.id, f"{project.name}: {', '.join(project.keywords)}"
                )
            )
    for edu in doc.education:
        if any(
            c.lower() == keyword.lower() or pattern.search(normalize(c, lower=False))
            for c in edu.courses
        ):
            found.append(
                Evidence("courses", edu.id, f"{edu.institution}: {', '.join(edu.courses)}")
            )
    return found


def build_brief(
    application: JobApplication,
    master: ResumeDocument | None,
    version: ResumeVersion | None,
    events: Iterable[EmailEvent],
) -> Brief:
    assert application.id is not None
    notes: list[str] = []
    sent = ResumeDocument.model_validate(version.tailored_json) if version else None
    if version is None:
        if master is not None:
            notes.append(
                "No resume version is linked, so this compares against your master resume."
            )
        else:
            notes.append("Add a master resume to compare job requirements against your experience.")
    elif not version.pdf_sha256:
        notes.append(f"Version {version.id} was never compiled; the PDF you sent isn't on record.")
    if not (application.archived_jd_markdown or "").strip():
        notes.append("No job description is saved, so there are no requirements to check.")

    requirements: list[Requirement] = []
    reference = sent or master
    if application.archived_jd_markdown and reference is not None:
        vocabulary_source = master or reference
        for keyword in jd_keywords(application.archived_jd_markdown, vocabulary_source):
            shown = _evidence(reference, keyword)
            if shown:
                requirements.append(Requirement(keyword, "shown", shown))
                continue
            in_master = _evidence(master, keyword) if master and sent else []
            requirements.append(
                Requirement(keyword, "cut", in_master)
                if in_master
                else Requirement(keyword, "missing")
            )
        order = {"missing": 0, "cut": 1, "shown": 2}
        requirements.sort(key=lambda r: (order[r.coverage], r.keyword.lower()))

    timeline = sorted(
        (TimelineItem(e.received_at, e.subject, e.detected_status) for e in events),
        key=lambda t: t.received_at,
    )
    return Brief(
        application_id=application.id,
        company=application.company,
        role=application.role,
        status=application.status.value,
        applied_at=application.applied_at,
        version_id=version.id if version else None,
        version_pdf_sha256=version.pdf_sha256 if version else None,
        jd_markdown=application.archived_jd_markdown,
        requirements=requirements,
        timeline=timeline,
        notes=notes,
    )
