"""Interview prep brief: what they asked for, what you sent, and where the gaps are.

Built from records only, deterministically, every time it is opened: the archived job
description, the exact resume version linked to the application, and the master. A
requirement is "shown" if the sent resume backs it, "cut" if the master backs it but it
was tailored out (true experience you can still bring up), or "missing" if nothing you've
verified backs it (prepare an honest answer rather than a bluff).
"""

from __future__ import annotations

from collections.abc import Iterable

from sqlmodel import Session, col, select

from app.models import EmailEvent, JobApplication, MasterResume, ResumeVersion
from app.schemas.brief import BriefRead, Coverage, EvidenceRead, RequirementRead, TimelineRead
from app.schemas.resume import ResumeDocument
from app.services.ats import jd_keywords, mentions, normalize
from app.services.lexicon import normalize_tag


def latest_version(
    session: Session, application_id: int, master_id: int | None = None
) -> tuple[ResumeVersion | None, MasterResume | None]:
    """The version that was sent and the resume it came from, or the oldest resume when there
    is no version. "Sent" means the newest one with a PDF; drafts come last. ``master_id``
    leaves only that resume and the versions made from it."""
    query = (
        select(ResumeVersion)
        .where(ResumeVersion.job_application_id == application_id)
        .order_by(
            col(ResumeVersion.pdf_sha256).is_(None),
            col(ResumeVersion.created_at).desc(),
            col(ResumeVersion.id).desc(),
        )
    )
    if master_id is not None:
        query = query.where(ResumeVersion.master_id == master_id)
    version = session.exec(query).first()
    if master_id is None and version is not None:
        master_id = version.master_id
    if master_id is not None:
        return version, session.get(MasterResume, master_id)
    return None, session.exec(select(MasterResume).order_by(col(MasterResume.id))).first()


def _evidence(doc: ResumeDocument, keyword: str) -> list[EvidenceRead]:
    def says(text: str) -> bool:
        return mentions(normalize(text, lower=False), keyword)

    def lists(words: Iterable[str]) -> bool:
        return any(w.lower() == keyword.lower() or says(w) for w in words)

    found: list[EvidenceRead] = []
    if doc.basics.label and says(doc.basics.label):
        found.append(EvidenceRead(where="headline", ref="basics.label", text=doc.basics.label))
    if doc.basics.summary and says(doc.basics.summary):
        found.append(EvidenceRead(where="summary", ref="basics.summary", text=doc.basics.summary))
    found += [
        EvidenceRead(where="bullet", ref=b.id, text=b.text)
        for _parent, b in doc.iter_bullets()
        if says(b.text) or lists([*b.tags, *map(normalize_tag, b.tags)])
    ]
    found += [
        EvidenceRead(where="project", ref=p.id, text=f"{p.name}: {p.description}")
        for p in doc.projects
        if p.description and says(p.description)
    ]
    found += [
        EvidenceRead(where="job title", ref=j.id, text=f"{j.position}, {j.company}")
        for j in doc.experience
        if says(j.position)
    ]
    found += [
        EvidenceRead(where="volunteer role", ref=v.id, text=f"{v.position}, {v.organization}")
        for v in doc.volunteering
        if says(v.position)
    ]
    found += [
        EvidenceRead(where="field of study", ref=e.id, text=f"{e.area}, {e.institution}")
        for e in doc.education
        if says(e.area)
    ]
    word_lists = [
        *(("skills", g.id, g.name, g.keywords) for g in doc.skills),
        *(("project tech", p.id, p.name, p.keywords) for p in doc.projects),
        *(("courses", e.id, e.institution, e.courses) for e in doc.education),
    ]
    found += [
        EvidenceRead(where=where, ref=ref, text=f"{name}: {', '.join(words)}")
        for where, ref, name, words in word_lists
        if lists(words)
    ]
    return found


def build_brief(
    application: JobApplication,
    master: ResumeDocument | None,
    version: ResumeVersion | None,
    events: Iterable[EmailEvent],
) -> BriefRead:
    assert application.id is not None
    notes: list[str] = []
    sent = ResumeDocument.model_validate(version.tailored_json) if version else None
    if version is None:
        if master is not None:
            notes.append(
                "You haven't made a version for this job, so this compares it with your full "
                "resume."
            )
        else:
            notes.append("Add your resume to compare it with what the job asks for.")
    elif not version.pdf_sha256:
        notes.append("The version for this job has no PDF, so what you sent isn't on record.")
    if not (application.archived_jd_markdown or "").strip():
        notes.append("No job description is saved, so there are no requirements to check.")

    requirements: list[RequirementRead] = []
    reference = sent or master
    if application.archived_jd_markdown and reference is not None:
        for keyword in jd_keywords(application.archived_jd_markdown, master or reference):
            coverage: Coverage = "shown"
            evidence = _evidence(reference, keyword)
            if not evidence:
                evidence = _evidence(master, keyword) if master and sent else []
                coverage = "cut" if evidence else "missing"
            requirements.append(
                RequirementRead(keyword=keyword, coverage=coverage, evidence=evidence)
            )
        order = {"missing": 0, "cut": 1, "shown": 2}
        requirements.sort(key=lambda r: (order[r.coverage], r.keyword.lower()))

    timeline = sorted(
        (
            TimelineRead(
                received_at=e.received_at, subject=e.subject, detected_status=e.detected_status
            )
            for e in events
        ),
        key=lambda t: t.received_at,
    )
    return BriefRead(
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
        pdf_url=f"/api/applications/{application.id}/brief.pdf",
    )
