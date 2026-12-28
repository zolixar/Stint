"""Tailor a master resume to one job, by model or by deterministic keyword ranking.

Either way the output is a *plan* that references master ids. ``apply_plan`` rebuilds the
resume from the master, so facts can only come from the master; any reworded text goes
through the same guardrails as a hand-made version, and failing edits are reverted and
reported instead of silently kept.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from app.schemas.resume import Bullet, ResumeDocument
from app.schemas.tailor import (
    PlanBullet,
    PlanEntry,
    PlanSkillGroup,
    ProposedEdit,
    RejectedChange,
    TailorPlan,
)
from app.services.ats import jd_keywords, mentions, normalize
from app.services.lexicon import BUZZWORDS, canonical, normalize_tag
from app.services.llm import LLMProvider, ProviderError
from app.services.tailoring import (
    MAX_EDIT_LENGTH,
    MAX_SUMMARY_LENGTH,
    check_edit,
    check_tailoring,
)

PROMPTS_DIR = Path(__file__).resolve().parents[2] / "prompts"
JD_CHAR_LIMIT = 12_000


# --------------------------------------------------------------------------- prompts


def _template(name: str) -> str:
    return (PROMPTS_DIR / name).read_text(encoding="utf-8")


def prompt_version() -> str:
    """Short hash of the prompt files, recorded with every proposal."""
    digest = hashlib.sha256()
    for name in ("tailor_system.md", "tailor_user.md"):
        digest.update(_template(name).encode())
    return digest.hexdigest()[:12]


def resume_outline(master: ResumeDocument) -> str:
    """The master as a compact, id-tagged outline: the only resume text the model sees."""
    lines: list[str] = []
    if master.basics.summary:
        lines += ["SUMMARY", f"  {master.basics.summary}", ""]
    lines.append("EXPERIENCE (keep every entry)")
    for job in master.experience:
        end = job.end_date or "present"
        lines.append(f"[{job.id}] {job.position}, {job.company} ({job.start_date} to {end})")
        lines += [f"  - [{b.id}] {b.text}" for b in job.highlights]
    if master.projects:
        lines += ["", "PROJECTS (optional)"]
        for p in master.projects:
            tech = f" ({', '.join(p.keywords)})" if p.keywords else ""
            lines.append(f"[{p.id}] {p.name}{tech}")
            lines += [f"  - [{b.id}] {b.text}" for b in p.highlights]
    if master.skills:
        lines += ["", "SKILLS"]
        lines += [f"[{g.id}] {g.name}: {', '.join(g.keywords)}" for g in master.skills]
    return "\n".join(lines)


def build_prompts(master: ResumeDocument, jd_text: str) -> tuple[str, str]:
    system = _template("tailor_system.md").replace("{buzzwords}", ", ".join(sorted(BUZZWORDS)))
    # Single-pass substitution prevents literal "{resume_outline}" in a job description from
    # expanding into a duplicate resume block.
    values = {
        "{job_description}": jd_text.strip()[:JD_CHAR_LIMIT],
        "{resume_outline}": resume_outline(master),
    }
    user = re.sub(
        r"\{job_description\}|\{resume_outline\}",
        lambda m: values[m.group(0)],
        _template("tailor_user.md"),
    )
    return system, user


def plan_schema() -> dict[str, Any]:
    return TailorPlan.model_json_schema()


def request_plan(provider: LLMProvider, master: ResumeDocument, jd_text: str) -> TailorPlan:
    """Ask the model for a plan. One retry with the validation error if the JSON is bad."""
    system, user = build_prompts(master, jd_text)
    schema = plan_schema()
    raw = provider.complete_json(system, user, schema)
    try:
        return TailorPlan.model_validate_json(raw)
    except ValidationError as first:
        problems = first.errors(include_url=False, include_input=False)[:5]
        retry_user = (
            f"{user}\n\nYour previous reply was not valid for the schema:\n"
            f"{problems}\nReply again with JSON only."
        )
        raw = provider.complete_json(system, retry_user, schema)
        try:
            return TailorPlan.model_validate_json(raw)
        except ValidationError as second:
            raise ProviderError(
                f"{provider.name} returned JSON that doesn't match the plan schema twice: "
                f"{second.error_count()} error(s)"
            ) from second


# --------------------------------------------------------------------------- deterministic


def _hits(text: str, keywords: Sequence[str]) -> int:
    norm = normalize(text, lower=False)
    return sum(1 for k in keywords if mentions(norm, k))


def rank_plan(master: ResumeDocument, jd_text: str) -> TailorPlan:
    """No model: order bullets, projects and skill keywords by job-keyword hits. No edits,
    nothing dropped. Python's sort is stable, so ties keep the master's order."""
    keywords = jd_keywords(jd_text, master)

    def bullet_score(b: Bullet) -> int:
        tags = " ".join(f"{t} {normalize_tag(t)}" for t in b.tags)
        return _hits(f"{b.text} {tags}", keywords)

    def entry(entry_id: str, bullets: Sequence[Bullet]) -> PlanEntry:
        ordered = sorted(bullets, key=bullet_score, reverse=True)
        return PlanEntry(id=entry_id, bullets=[PlanBullet(id=b.id) for b in ordered])

    projects = sorted(
        master.projects,
        key=lambda p: (
            sum(bullet_score(b) for b in p.highlights) + _hits(" ".join(p.keywords), keywords)
        ),
        reverse=True,
    )
    wanted = {canonical(k) for k in keywords}
    return TailorPlan(
        experience=[entry(j.id, j.highlights) for j in master.experience],
        projects=[entry(p.id, p.highlights) for p in projects],
        skills=[
            PlanSkillGroup(
                id=g.id,
                keywords=sorted(g.keywords, key=lambda k: canonical(k) not in wanted),
            )
            for g in master.skills
        ],
    )


# --------------------------------------------------------------------------- apply


@dataclass
class AppliedPlan:
    tailored: ResumeDocument
    edits: list[ProposedEdit] = field(default_factory=list)
    rejected: list[RejectedChange] = field(default_factory=list)
    ignored_ids: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def apply_plan(master: ResumeDocument, plan: TailorPlan) -> AppliedPlan:
    out = AppliedPlan(tailored=master)
    doc: dict[str, Any] = master.model_dump(mode="json")
    extra_terms = master.keyword_vocabulary()

    def edit_text(
        path: str, bullet_id: str | None, before: str, proposed: str | None, reason: str | None
    ) -> str:
        if proposed is None or normalize(proposed) == normalize(before):
            return before
        violations = check_edit(
            before,
            proposed,
            path,
            extra_terms=extra_terms,
            max_length=MAX_EDIT_LENGTH if bullet_id else MAX_SUMMARY_LENGTH,
        )
        if violations:
            out.rejected.append(RejectedChange(path=path, proposed=proposed, violations=violations))
            return before
        out.edits.append(
            ProposedEdit(
                path=path, bullet_id=bullet_id, before=before, after=proposed, reason=reason
            )
        )
        return proposed

    if master.basics.summary:
        doc["basics"]["summary"] = edit_text(
            "basics.summary", None, master.basics.summary, plan.summary, None
        )
    elif plan.summary and plan.summary.strip():
        out.notes.append("basics.summary: ignored proposed summary because the master has none")

    def rebuild(section: str, plan_entries: list[PlanEntry], keep_all: bool) -> None:
        originals = {e["id"]: e for e in doc[section]}
        chosen: list[dict[str, Any]] = []
        seen: set[str] = set()
        for pe in plan_entries:
            if pe.id not in originals or pe.id in seen:
                out.ignored_ids.append(pe.id)
                continue
            seen.add(pe.id)
            original = originals[pe.id]
            by_id = {b["id"]: b for b in original["highlights"]}
            bullets: list[dict[str, Any]] = []
            for pb in pe.bullets:
                if pb.id not in by_id or any(b["id"] == pb.id for b in bullets):
                    out.ignored_ids.append(pb.id)
                    continue
                b = dict(by_id[pb.id])
                b["text"] = edit_text(
                    f"{section}.{pe.id}.{pb.id}", pb.id, b["text"], pb.text, pb.reason
                )
                bullets.append(b)
            if not bullets and original["highlights"]:
                bullets = original["highlights"]
                out.notes.append(f"{pe.id}: no bullets were chosen, so all were kept")
            chosen.append({**original, "highlights": bullets})
        if keep_all:
            for entry_id, original in originals.items():
                if entry_id not in seen:
                    chosen.append(original)
                    out.notes.append(f"{entry_id} was left out of the plan and has been kept")
        doc[section] = chosen

    rebuild("experience", plan.experience, keep_all=True)
    rebuild("projects", plan.projects, keep_all=False)

    groups = {g["id"]: g for g in doc["skills"]}
    skills: list[dict[str, Any]] = []
    seen_groups: set[str] = set()
    for pg in plan.skills:
        group = groups.get(pg.id)
        if group is None or pg.id in seen_groups:
            out.ignored_ids.append(pg.id)
            continue
        seen_groups.add(pg.id)
        kept = [k for k in pg.keywords if k in group["keywords"]]
        invented = [k for k in pg.keywords if k not in group["keywords"]]
        if invented:
            out.notes.append(f"{pg.id}: ignored keywords not in the master: {', '.join(invented)}")
        if kept:
            skills.append({**group, "keywords": list(dict.fromkeys(kept))})
    doc["skills"] = skills or doc["skills"]

    out.tailored = ResumeDocument.model_validate(doc)
    # Belt and braces: the rebuilt resume must pass the same checks as any version.
    if violations := check_tailoring(master, out.tailored):
        raise RuntimeError(f"apply_plan produced an invalid version: {violations}")
    return out
