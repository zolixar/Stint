"""Tailoring guardrails and the structured diff against the master.

A tailored resume may only *select, reorder and minimally edit* what the master already
says. These checks are deterministic and run on every version, whoever produced it (a
person today, a local LLM in Phase 3):

* every entry and bullet id must exist in the master, in the same section / under the same
  parent; facts on an entry (company, title, dates, school…) cannot change;
* keywords, courses and profiles can be dropped or reordered, never added;
* an edited sentence may not introduce a number, a technical term or a buzzword its master
  sentence lacked, and must stay recognisably the same sentence.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Sequence
from difflib import SequenceMatcher
from typing import Any

from app.schemas.diff import (
    BulletDiff,
    DiffStats,
    EntryDiff,
    FieldDiff,
    ItemDiff,
    ResumeDiff,
    SectionName,
    Violation,
)
from app.schemas.resume import Bullet, ResumeDocument
from app.services.ats import mentions, normalize, term_pattern
from app.services.lexicon import BUZZWORDS, TECH_TERMS
from app.services.sequence import longest_increasing_positions, merge_removed

SECTIONS: tuple[SectionName, ...] = (
    "experience",
    "projects",
    "education",
    "volunteering",
    "skills",
)
_LIST_FIELDS = {"highlights", "keywords", "courses"}
_LOCKED_BASICS = ("name", "email")
_REMOVABLE_BASICS = ("label", "phone", "location", "url")
MIN_SIMILARITY = 0.5
MAX_EDIT_LENGTH = 500
MAX_SUMMARY_LENGTH = 1000
"""Both are the limits of the resume schema."""

# A number with its currency sign and its unit, so turning "300 requests" into "300%" or
# "120 ms" into "120 s" is caught as an invented quantity. "%" and "×" end a word by themselves,
# so no \b can follow them. A unit may stand apart from its number, except the ones that are also
# words: "3 US offices" and "5 HR teams" are plain counts. A sign counts only at the start of a
# word: in "3-5 engineers" and "2022-2024" it is a dash between two numbers.
_QUANTITY = re.compile(
    r"(?P<prefix>[$€£¥]|(?<!\w)[+-])?(?P<num>\d+(?:[.,]\d+)*)"
    r"(?:\s?(?P<percent>%)|\s?(?P<times>×)"
    r"|(?:\s?(?P<apart>ms|ns|[µμ]s|min|hrs|kb|mb|gb|tb|pb)|(?P<joined>us|hr|x|k|m|b|s|h))\b)?",
    re.IGNORECASE,
)
_WORD = re.compile(r"[\w'+#./-]+")


# --------------------------------------------------------------------------- text edits


def _quantities(text: str) -> Counter[str]:
    out: Counter[str] = Counter()
    for m in _QUANTITY.finditer(normalize(text)):
        prefix = m.group("prefix") or ""
        num = m.group("num").replace(",", "")
        unit = m["percent"] or m["times"] or m["apart"] or m["joined"] or ""
        suffix = unit.lower().replace("×", "x").replace("µ", "μ")
        out[f"{prefix}{num}{suffix}"] += 1
    return out


def _phrases_in(text: str, vocabulary: frozenset[str] | set[str]) -> set[str]:
    norm = normalize(text, lower=False)
    return {term for term in vocabulary if term_pattern(term).search(norm)}


def word_similarity(before: str, after: str) -> float:
    a = _WORD.findall(normalize(before))
    b = _WORD.findall(normalize(after))
    if not a and not b:  # only punctuation on both sides: there are no words to compare
        return float(normalize(before) == normalize(after))
    return round(SequenceMatcher(None, a, b, autojunk=False).ratio(), 3)


def check_edit(
    before: str,
    after: str,
    path: str,
    *,
    extra_terms: frozenset[str] | set[str] | None = None,
    max_length: int = MAX_EDIT_LENGTH,
) -> list[Violation]:
    if normalize(before) == normalize(after):
        return []
    if not after.strip():
        return [Violation(code="rewrite_too_large", path=path, message="Leaves nothing to read.")]
    out: list[Violation] = []
    if len(after.strip()) > max_length:
        out.append(
            Violation(
                code="too_long",
                path=path,
                message=f"Longer than {max_length} characters.",
            )
        )
    if new_q := sorted((_quantities(after) - _quantities(before)).keys()):
        out.append(
            Violation(
                code="new_number",
                path=path,
                message=f"Adds a number your sentence doesn't have: {', '.join(new_q)}.",
            )
        )
    tech_vocab = TECH_TERMS | extra_terms if extra_terms else TECH_TERMS
    said = normalize(before, lower=False)
    # Another spelling of what you wrote, such as Postgres for PostgreSQL, claims nothing new.
    if new := sorted(t for t in _phrases_in(after, tech_vocab) if not mentions(said, t)):
        out.append(
            Violation(
                code="new_term",
                path=path,
                message=f"Claims something your sentence doesn't mention: {', '.join(new)}.",
            )
        )
    if new := sorted(_phrases_in(after, BUZZWORDS) - _phrases_in(before, BUZZWORDS)):
        out.append(Violation(code="buzzword", path=path, message=f"Adds filler: {', '.join(new)}."))
    similarity = word_similarity(before, after)
    if similarity < MIN_SIMILARITY:
        out.append(
            Violation(
                code="rewrite_too_large",
                path=path,
                message=f"Rewrites too much: only {similarity:.0%} of your wording is left, and at "
                f"least {MIN_SIMILARITY:.0%} must stay.",
            )
        )
    return out


# --------------------------------------------------------------------------- validation


def _entries(doc: ResumeDocument, section: SectionName) -> Sequence[Any]:
    entries: Sequence[Any] = getattr(doc, section)
    return entries


def _facts(entry: Any) -> dict[str, Any]:
    facts: dict[str, Any] = entry.model_dump(exclude=_LIST_FIELDS)
    return facts


def _subset(
    master: Sequence[str], tailored: Sequence[str], path: str, what: str
) -> list[Violation]:
    out: list[Violation] = []
    extra = [v for v in tailored if v not in master]
    if extra:
        message = f"Adds {what} {', '.join(extra)}."
        out.append(Violation(code="new_item", path=path, message=message))
    counts = Counter(master)
    dupes: list[str] = []
    seen_counts: Counter[str] = Counter()
    for v in tailored:
        if v not in master:
            continue
        seen_counts[v] += 1
        if seen_counts[v] > counts[v] and v not in dupes:
            dupes.append(v)
    if dupes:
        out.append(
            Violation(
                code="duplicate_item",
                path=path,
                message=f"Lists {what} {', '.join(dupes)} twice.",
            )
        )
    return out


def check_tailoring(master: ResumeDocument, tailored: ResumeDocument) -> list[Violation]:
    out: list[Violation] = []
    extra_terms = master.keyword_vocabulary()

    mb, tb = master.basics, tailored.basics
    for key in _LOCKED_BASICS:
        if getattr(tb, key) != getattr(mb, key):
            out.append(
                Violation(code="fact_changed", path=f"basics.{key}", message="Can't change.")
            )
    for key in _REMOVABLE_BASICS:
        value = getattr(tb, key)
        if value is not None and value != getattr(mb, key):
            out.append(
                Violation(
                    code="fact_changed",
                    path=f"basics.{key}",
                    message="Can be kept or removed, not rewritten.",
                )
            )
    if tb.summary is not None:
        if mb.summary is None:
            out.append(Violation(code="new_item", path="basics.summary", message="Adds a summary."))
        else:
            out.extend(
                check_edit(
                    mb.summary,
                    tb.summary,
                    "basics.summary",
                    extra_terms=extra_terms,
                    max_length=MAX_SUMMARY_LENGTH,
                )
            )

    master_profiles_by_url = {p.url: p for p in mb.profiles}
    out.extend(
        _subset(
            [p.url for p in mb.profiles],
            [p.url for p in tb.profiles],
            "basics.profiles",
            "profile",
        )
    )
    for idx, profile in enumerate(tb.profiles):
        orig_profile = master_profiles_by_url.get(profile.url)
        if orig_profile is not None and (
            profile.network != orig_profile.network or profile.username != orig_profile.username
        ):
            out.append(
                Violation(
                    code="fact_changed",
                    path=f"basics.profiles[{idx}]",
                    message="A link's site and username can't change.",
                )
            )

    master_section_of = {e.id: section for section in SECTIONS for e in _entries(master, section)}
    master_bullets = {b.id: (parent, b) for parent, b in master.iter_bullets()}

    for section in SECTIONS:
        master_by_id = {e.id: e for e in _entries(master, section)}
        for i, entry in enumerate(_entries(tailored, section)):
            path = f"{section}[{i}]({entry.id})"
            original = master_by_id.get(entry.id)
            if original is None:
                home = master_section_of.get(entry.id)
                out.append(
                    Violation(
                        code="wrong_section" if home else "unknown_id",
                        path=path,
                        message=f"Belongs in {home}." if home else "Isn't in your resume.",
                    )
                )
                continue
            changed = [k for k, v in _facts(entry).items() if _facts(original).get(k) != v]
            if changed:
                out.append(
                    Violation(
                        code="fact_changed",
                        path=path,
                        message=f"Changes {', '.join(changed)}. Dates, titles and names always "
                        "come from your resume.",
                    )
                )
            for list_field in ("keywords", "courses"):
                if hasattr(entry, list_field):
                    out.extend(
                        _subset(
                            getattr(original, list_field),
                            getattr(entry, list_field),
                            f"{path}.{list_field}",
                            list_field[:-1],
                        )
                    )
            for j, bullet in enumerate(getattr(entry, "highlights", [])):
                bpath = f"{path}.highlights[{j}]({bullet.id})"
                found = master_bullets.get(bullet.id)
                if found is None:
                    out.append(
                        Violation(code="unknown_id", path=bpath, message="Isn't in your resume.")
                    )
                elif found[0] != entry.id:
                    out.append(
                        Violation(
                            code="parent_changed",
                            path=bpath,
                            message=f"Belongs under {found[0]}, not {entry.id}.",
                        )
                    )
                else:
                    out.extend(
                        check_edit(found[1].text, bullet.text, bpath, extra_terms=extra_terms)
                    )
                    out.extend(_subset(found[1].tags, bullet.tags, f"{bpath}.tags", "tag"))
    return out


# --------------------------------------------------------------------------- diff


def _title(section: SectionName, entry: Any) -> str:
    if section == "experience":
        return f"{entry.position}, {entry.company}"
    if section == "education":
        return str(entry.institution)
    if section == "volunteering":
        return f"{entry.position}, {entry.organization}"
    return str(entry.name)


def _item_diffs(master: Sequence[str], tailored: Sequence[str]) -> list[ItemDiff]:
    # A master can list the same word twice, so each use takes the next place it has there.
    places: dict[str, list[int]] = {}
    for i, v in enumerate(master):
        places.setdefault(v, []).append(i)
    matched = [(places[v].pop(0), v) for v in tailored if places.get(v)]
    in_place = longest_increasing_positions([i for i, _ in matched])
    kept = [
        (i, ItemDiff(value=v, status="kept", moved=n not in in_place))
        for n, (i, v) in enumerate(matched)
    ]
    left = sorted((i, v) for v, unused in places.items() for i in unused)
    removed = [(i, ItemDiff(value=v, status="removed", moved=False)) for i, v in left]
    return [d for _, d in merge_removed(kept, removed, lambda t: t[0])]


def _bullet_diffs(master: Sequence[Bullet], tailored: Sequence[Bullet]) -> list[BulletDiff]:
    master_ids = [b.id for b in master]
    from_index = [master_ids.index(b.id) for b in tailored]
    in_place = longest_increasing_positions(from_index)
    kept = [
        BulletDiff(
            id=b.id,
            status="unchanged" if normalize(b.text) == normalize(master[f].text) else "edited",
            moved=i not in in_place,
            from_index=f,
            to_index=i,
            before=master[f].text,
            after=b.text,
        )
        for i, (b, f) in enumerate(zip(tailored, from_index, strict=True))
    ]
    tailored_ids = {b.id for b in tailored}
    removed = [
        BulletDiff(
            id=b.id,
            status="removed",
            moved=False,
            from_index=i,
            to_index=None,
            before=b.text,
            after=None,
        )
        for i, b in enumerate(master)
        if b.id not in tailored_ids
    ]
    return merge_removed(kept, removed, lambda d: d.from_index)


def _field(name: str, before: str | None, after: str | None) -> FieldDiff:
    if after is None:
        status = "unchanged" if before is None else "removed"
    else:
        status = (
            "unchanged"
            if before is not None and normalize(before) == normalize(after)
            else "edited"
        )
    return FieldDiff(field=name, status=status, before=before, after=after)


def diff_resumes(master: ResumeDocument, tailored: ResumeDocument) -> ResumeDiff:
    """Structured diff. Assumes ``check_tailoring`` returned no violations."""
    mb, tb = master.basics, tailored.basics
    basics = [
        _field(key, getattr(mb, key), getattr(tb, key))
        for key in ("label", "phone", "location", "url", "summary")
    ]
    profiles = _item_diffs([p.url for p in mb.profiles], [p.url for p in tb.profiles])

    entries: list[EntryDiff] = []
    for section in SECTIONS:
        m_entries, t_entries = _entries(master, section), _entries(tailored, section)
        m_ids = [e.id for e in m_entries]
        from_index = [m_ids.index(e.id) for e in t_entries]
        in_place = longest_increasing_positions(from_index)
        kept: list[EntryDiff] = []
        for i, (entry, f) in enumerate(zip(t_entries, from_index, strict=True)):
            original = m_entries[f]
            items_field = "courses" if section == "education" else "keywords"
            kept.append(
                EntryDiff(
                    section=section,
                    id=entry.id,
                    title=_title(section, entry),
                    status="kept",
                    moved=i not in in_place,
                    from_index=f,
                    to_index=i,
                    bullets=_bullet_diffs(
                        getattr(original, "highlights", []), getattr(entry, "highlights", [])
                    ),
                    items=_item_diffs(
                        getattr(original, items_field, []), getattr(entry, items_field, [])
                    ),
                )
            )
        t_ids = {e.id for e in t_entries}
        items_field = "courses" if section == "education" else "keywords"
        removed = [
            EntryDiff(
                section=section,
                id=e.id,
                title=_title(section, e),
                status="removed",
                moved=False,
                from_index=i,
                to_index=None,
                bullets=_bullet_diffs(getattr(e, "highlights", []), []),
                items=_item_diffs(getattr(e, items_field, []), []),
            )
            for i, e in enumerate(m_entries)
            if e.id not in t_ids
        ]
        entries.extend(merge_removed(kept, removed, lambda d: d.from_index))

    kept_bullets = [b for e in entries if e.status == "kept" for b in e.bullets]
    kept_items = [i for e in entries if e.status == "kept" for i in e.items]
    stats = DiffStats(
        bullets_unchanged=sum(b.status == "unchanged" for b in kept_bullets),
        bullets_edited=sum(b.status == "edited" for b in kept_bullets),
        bullets_moved=sum(b.moved for b in kept_bullets),
        bullets_removed=sum(b.status == "removed" for e in entries for b in e.bullets),
        entries_moved=sum(e.moved for e in entries),
        entries_removed=sum(e.status == "removed" for e in entries),
        header_changed=any(f.status != "unchanged" for f in basics)
        or any(p.status == "removed" or p.moved for p in profiles),
        skills_moved=any(i.moved for i in kept_items),
        skills_removed=any(i.status == "removed" for i in kept_items),
    )
    return ResumeDiff(base=master, basics=basics, profiles=profiles, entries=entries, stats=stats)
