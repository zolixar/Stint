"""Deterministic ATS stress-test.

The compiled PDF goes through real open-source text extractors (pypdf, pdfplumber and,
when installed, poppler's pdftotext). For each engine we report the exact text it sees and
check it against the source resume: are contact fields and every bullet recoverable, do
bullets come out in source order (multi-column layouts break this), are there garbled
glyphs, and which job-description keywords survive extraction. No LLM is involved.
"""

from __future__ import annotations

import logging
import re
import subprocess
import unicodedata
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path
from typing import Any

import pdfplumber
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject

from app.config import Settings
from app.schemas.ats import (
    ATSReport,
    BulletCheck,
    BulletRecovery,
    EngineName,
    EngineResult,
    FieldCheck,
    Flag,
    FontInfo,
    GlyphIssue,
    KeywordCoverage,
    MatchLevel,
    ReadingOrder,
    Severity,
)
from app.schemas.resume import ResumeDocument
from app.services.compiler import sha256_file
from app.services.lexicon import CASE_SENSITIVE_TERMS, TECH_TERMS, canonical, spellings
from app.services.sequence import longest_increasing_positions
from app.services.toolchain import ToolMissingError, resolve

logging.getLogger("pypdf").setLevel(logging.ERROR)
logging.getLogger("pdfminer").setLevel(logging.ERROR)

# --------------------------------------------------------------------------- normalization

_TRANSLATE = {
    **dict.fromkeys(map(ord, "‐‑‒–—―−"), "-"),
    ord("‘"): "'",
    ord("’"): "'",
    ord("“"): '"',
    ord("”"): '"',
    ord(" "): " ",
    ord("­"): None,  # soft hyphen
}
_HYPHEN_BREAK = re.compile(r"(?<=\w)-\s+(?=\w)")
_WS = re.compile(r"\s+")


def normalize(text: str, *, lower: bool = True) -> str:
    """Canonical form used on *both* sides of every comparison."""
    text = unicodedata.normalize("NFKC", text).translate(_TRANSLATE)
    text = _HYPHEN_BREAK.sub("-", text)
    text = _WS.sub(" ", text).strip()
    return text.lower() if lower else text


def _nospace(text: str) -> str:
    return _WS.sub("", normalize(text))


class _Haystack:
    def __init__(self, raw: str) -> None:
        self.norm = normalize(raw)
        self.nospace = _WS.sub("", self.norm)
        self.cased = normalize(raw, lower=False)

    def level(self, needle: str) -> MatchLevel:
        if normalize(needle) in self.norm:
            return "exact"
        if _nospace(needle) in self.nospace:
            return "spacing_only"
        return "missing"

    def overlap(self, needle: str) -> float:
        a = _nospace(needle)
        if not a:
            return 1.0
        match = SequenceMatcher(None, a, self.nospace, autojunk=False).find_longest_match(
            0, len(a), 0, len(self.nospace)
        )
        return round(match.size / len(a), 3)


# --------------------------------------------------------------------------- extraction


def _extract_pypdf(path: Path, _settings: Settings) -> str:
    reader = PdfReader(path)
    return "\n".join(page.extract_text() or "" for page in reader.pages)


def _extract_pdfplumber(path: Path, _settings: Settings) -> str:
    with pdfplumber.open(path) as pdf:
        return "\n".join(page.extract_text() or "" for page in pdf.pages)


def _extract_pdftotext(path: Path, settings: Settings) -> str:
    binary = resolve("pdftotext", settings)
    proc = subprocess.run(
        [binary, "-enc", "UTF-8", str(path), "-"], capture_output=True, timeout=30
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode("utf-8", "replace").strip())
    return proc.stdout.decode("utf-8", "replace")


EXTRACTORS: dict[EngineName, Callable[[Path, Settings], str]] = {
    "pypdf": _extract_pypdf,
    "pdfplumber": _extract_pdfplumber,
    "pdftotext": _extract_pdftotext,
}

# --------------------------------------------------------------------------- checks


def _bare_url(url: str) -> str:
    return re.sub(r"^https?://", "", url).rstrip("/")


def contact_fields(resume: ResumeDocument) -> list[tuple[str, str]]:
    b = resume.basics
    fields: list[tuple[str, str]] = [("name", b.name), ("email", b.email)]
    if b.phone:
        fields.append(("phone", b.phone))
    if b.location:
        fields.append(("location", b.location))
    if b.url:
        fields.append(("url", _bare_url(b.url)))
    fields.extend((f"profile:{p.network}", _bare_url(p.url)) for p in b.profiles)
    return fields


def _check_bullets(resume: ResumeDocument, hay: _Haystack) -> tuple[BulletRecovery, ReadingOrder]:
    checks: list[BulletCheck] = []
    positions: list[tuple[str, int]] = []
    cursor = 0
    for parent_id, bullet in resume.iter_bullets():
        level = hay.level(bullet.text)
        checks.append(
            BulletCheck(
                id=bullet.id,
                parent_id=parent_id,
                text=bullet.text,
                level=level,
                best_overlap=1.0 if level != "missing" else hay.overlap(bullet.text),
            )
        )
        if level != "missing":
            needle = _nospace(bullet.text)
            # Search from the previous bullet's end first so duplicate bullets or phrases
            # echoed in the summary don't produce false out-of-order flags; fall back to 0
            # so genuinely reordered (e.g. multi-column) bullets still resolve before cursor.
            pos = hay.nospace.find(needle, cursor)
            if pos == -1:
                pos = hay.nospace.find(needle)
            else:
                cursor = pos + len(needle)
            positions.append((bullet.id, pos))

    exact = sum(c.level == "exact" for c in checks)
    spacing = sum(c.level == "spacing_only" for c in checks)
    total = len(checks)
    recovery = BulletRecovery(
        total=total,
        exact=exact,
        spacing_only=spacing,
        missing=total - exact - spacing,
        ratio=round((exact + spacing) / total, 3) if total else 1.0,
        checks=checks,
    )
    keep = longest_increasing_positions([pos for _, pos in positions])
    out_of_order = [bid for i, (bid, _) in enumerate(positions) if i not in keep]
    return recovery, ReadingOrder(in_order=not out_of_order, out_of_order_ids=out_of_order)


_CID = re.compile(r"\(cid:\d+\)")


def glyph_issues(raw: str) -> list[GlyphIssue]:
    buckets: dict[str, list[str]] = {
        "cid": _CID.findall(raw),
        "private_use": [c for c in raw if "" <= c <= ""],
        "ligature": [c for c in raw if "ﬀ" <= c <= "ﬆ"],
        "replacement_char": [c for c in raw if c == "�"],
        "control_char": [c for c in raw if unicodedata.category(c) == "Cc" and c not in "\n\r\t\f"],
    }
    return [
        GlyphIssue(kind=kind, count=len(hits), sample=repr("".join(hits[:5])))
        for kind, hits in buckets.items()
        if hits
    ]


_CASE_SENSITIVE_LOWER = frozenset(t.lower() for t in CASE_SENSITIVE_TERMS)


def _needs_exact_case(term: str) -> bool:
    if term.lower() in _CASE_SENSITIVE_LOWER:
        return True
    # Very short candidate-defined skills (1-2 alphanumeric chars like "Go", "C", "R")
    # must match exact case to avoid matching substrings or ordinary words.
    return len(term) <= 2 and term.isalpha()


@lru_cache(maxsize=4096)
def term_pattern(term: str, *, case_insensitive: bool = False) -> re.Pattern[str]:
    """Finds ``term`` as a whole word in text that went through :func:`normalize`."""
    term = normalize(term, lower=False)
    flags = re.IGNORECASE if (case_insensitive or not _needs_exact_case(term)) else 0
    # "Go-to-market" and "Go-live" aren't the language.
    prose = r"(?!-(?:to|live|getter)\b)" if term == "Go" else ""
    return re.compile(rf"(?<![\w+#.]){re.escape(term)}(?![\w+#]){prose}", flags)


def mentions(text: str, term: str) -> bool:
    """Whether normalized ``text`` has ``term`` in any of its spellings."""
    return any(term_pattern(name).search(text) for name in spellings(term))


def jd_keywords(jd_text: str, resume: ResumeDocument) -> list[str]:
    """Known technical terms (lexicon ∪ the candidate's verified skills) present in the JD."""
    jd = normalize(jd_text, lower=False)
    # Canonical TECH_TERMS win case-folding ties over candidate spellings, and tie-breaking
    # on exact string makes the result deterministic across PYTHONHASHSEED values.
    candidates: dict[str, str] = {}
    for term in sorted(resume.keyword_vocabulary(), key=lambda s: (s.lower(), s)):
        for name in spellings(term):
            candidates.setdefault(name.lower(), name)
    for term in sorted(TECH_TERMS, key=lambda s: (s.lower(), s)):
        for name in spellings(term):
            if name != "Go":  # too common a word, unless it is one of your skills
                candidates.setdefault(name.lower(), name)
        candidates[term.lower()] = term

    found = [
        term
        for term in sorted(candidates.values(), key=lambda s: (s.lower(), s))
        if term_pattern(term).search(jd)
    ]
    # "Postgres" and "PostgreSQL" are one requirement, shown the way this job writes it first.
    by_meaning: dict[str, str] = {}
    for term in sorted(found, key=lambda t: t.lower() != canonical(t)):
        by_meaning.setdefault(canonical(term), term)
    return [term for term in found if by_meaning[canonical(term)] == term]


def keyword_coverage(keywords: list[str], hay: _Haystack, source: str) -> KeywordCoverage:
    matched = [k for k in keywords if mentions(hay.cased, k)]
    missing = [k for k in keywords if k not in matched]
    return KeywordCoverage(
        jd_source=source,
        jd_keywords=keywords,
        matched=matched,
        missing=missing,
        ratio=round(len(matched) / len(keywords), 3) if keywords else None,
    )


# --------------------------------------------------------------------------- fonts


def _resolve(obj: Any) -> Any:
    return obj.get_object() if hasattr(obj, "get_object") else obj


def _font_embedded(font: DictionaryObject) -> bool:
    candidates = [font]
    descendants = _resolve(font.get("/DescendantFonts"))
    if isinstance(descendants, ArrayObject):
        candidates.extend(
            resolved for d in descendants if isinstance((resolved := _resolve(d)), DictionaryObject)
        )
    for f in candidates:
        desc = _resolve(f.get("/FontDescriptor"))
        if isinstance(desc, DictionaryObject) and any(
            k in desc for k in ("/FontFile", "/FontFile2", "/FontFile3")
        ):
            return True
    return False


def inspect_fonts(reader: PdfReader) -> list[FontInfo]:
    fonts: dict[tuple[str, str], FontInfo] = {}
    visited: set[int] = set()

    def walk(resources: Any, depth: int = 0) -> None:
        res = _resolve(resources)
        if not isinstance(res, DictionaryObject) or id(res) in visited or depth > 8:
            return
        visited.add(id(res))
        font_dict = _resolve(res.get("/Font"))
        if isinstance(font_dict, DictionaryObject):
            for key, ref in font_dict.items():
                font = _resolve(ref)
                if not isinstance(font, DictionaryObject):
                    continue
                name = str(font.get("/BaseFont", key)).lstrip("/")
                subtype = str(font.get("/Subtype", "?")).lstrip("/")
                embedded = _font_embedded(font)
                has_to_unicode = "/ToUnicode" in font
                fkey = (name, subtype)
                existing = fonts.get(fkey)
                if existing is None:
                    fonts[fkey] = FontInfo(
                        name=name,
                        subtype=subtype,
                        embedded=embedded,
                        has_to_unicode=has_to_unicode,
                    )
                else:
                    # Keep the strictest safety status if two font objects share a name.
                    fonts[fkey] = FontInfo(
                        name=name,
                        subtype=subtype,
                        embedded=existing.embedded and embedded,
                        has_to_unicode=existing.has_to_unicode and has_to_unicode,
                    )
                if "/Resources" in font:  # Type3 glyph procedures
                    walk(font["/Resources"], depth + 1)
        xobjects = _resolve(res.get("/XObject"))
        if isinstance(xobjects, DictionaryObject):
            for ref in xobjects.values():
                xo = _resolve(ref)
                if isinstance(xo, DictionaryObject) and xo.get("/Subtype") == "/Form":
                    walk(xo.get("/Resources"), depth + 1)

    for page in reader.pages:
        walk(page.get("/Resources"))
    return sorted(fonts.values(), key=lambda f: (f.name, f.subtype))


# --------------------------------------------------------------------------- report


def _run_engine(
    engine: EngineName,
    pdf_path: Path,
    resume: ResumeDocument,
    settings: Settings,
    keywords: list[str] | None,
    jd_source: str,
) -> EngineResult:
    try:
        raw = EXTRACTORS[engine](pdf_path, settings)
    except ToolMissingError as exc:
        return EngineResult(engine=engine, status="skipped", detail=str(exc))
    except Exception as exc:  # an extractor crashing is itself a finding, not a 500
        return EngineResult(engine=engine, status="error", detail=f"{type(exc).__name__}: {exc}")

    hay = _Haystack(raw)
    bullets, order = _check_bullets(resume, hay)
    return EngineResult(
        engine=engine,
        status="ok",
        raw_text=raw,
        char_count=len(raw),
        contact=[
            FieldCheck(field=name, expected=value, level=hay.level(value))
            for name, value in contact_fields(resume)
        ],
        bullets=bullets,
        reading_order=order,
        glyph_issues=glyph_issues(raw),
        keyword_coverage=(
            keyword_coverage(keywords, hay, jd_source) if keywords is not None else None
        ),
    )


def _names(items: Iterable[object]) -> str:
    return ", ".join(str(i) for i in items)


def _start(text: str) -> str:
    """Enough of a bullet to recognize it by."""
    words = text.split()
    return f"“{' '.join(words[:6])}{'…' if len(words) > 6 else ''}”"


def _flags(engines: Iterable[EngineResult], fonts: list[FontInfo], pages: int) -> list[Flag]:
    flags: list[Flag] = []

    def add(severity: Severity, code: str, message: str, *names: EngineName) -> None:
        flags.append(Flag(severity=severity, code=code, message=message, engines=list(names)))

    ok: list[EngineResult] = []
    for e in engines:
        if e.status == "ok":
            ok.append(e)
        else:
            sev: Severity = "info" if e.status == "skipped" else "warning"
            add(sev, f"engine_{e.status}", e.detail or "", e.engine)

    if not ok:
        add(
            "error",
            "no_extractors_succeeded",
            "No program could read this PDF, so there is nothing to check.",
        )

    for e in ok:
        name = e.engine
        if e.char_count < 50:
            add(
                "error",
                "no_text_layer",
                "Almost no text can be read from this PDF. It may be a picture of text.",
                name,
            )
        for fc in e.contact:
            label = f"Your {fc.field.replace(':', ' ')} ({fc.expected})"
            if fc.level == "missing":
                add(
                    "error",
                    "contact_unreadable",
                    f"{label} can't be read back from the PDF.",
                    name,
                )
            elif fc.level == "spacing_only":
                add(
                    "warning",
                    "contact_spacing",
                    f"{label} is readable only if spaces are ignored.",
                    name,
                )
        if e.bullets is None or e.reading_order is None:
            continue
        b = e.bullets
        if b.missing:
            lost = [_start(c.text) for c in b.checks if c.level == "missing"]
            add(
                "error",
                "bullets_missing",
                f"{b.missing} of {b.total} bullets can't be read back whole: {_names(lost)}",
                name,
            )
        if b.spacing_only:
            add(
                "warning",
                "spacing_mangled",
                f"{b.spacing_only} bullets are readable only if spaces are ignored: words run "
                "together or are split.",
                name,
            )
        if not e.reading_order.in_order:
            texts = {c.id: c.text for c in b.checks}
            moved = [_start(texts.get(i, i)) for i in e.reading_order.out_of_order_ids]
            add(
                "error",
                "reading_order",
                f"{len(moved)} bullets are read in the wrong order, as happens with columns, "
                f"tables and text boxes: {_names(moved)}",
                name,
            )
        for gi in e.glyph_issues:
            add(
                "warning" if gi.kind == "ligature" else "error",
                f"glyph_{gi.kind}",
                f"{gi.count} broken characters in the text, such as {gi.sample}",
                name,
            )
        kc = e.keyword_coverage
        if kc is not None and kc.missing:
            add(
                "info",
                "keywords_missing",
                f"{len(kc.missing)} of the job's {len(kc.jd_keywords)} keywords aren't in this "
                f"resume: {_names(kc.missing)}",
                name,
            )

    ratios = {e.engine: e.bullets.ratio for e in ok if e.bullets is not None}
    if len(set(ratios.values())) > 1:
        add(
            "warning",
            "engine_disagreement",
            "The programs disagree on how many bullets are whole: "
            + _names(f"{name} {ratio:.0%}" for name, ratio in ratios.items()),
            *ratios,
        )

    for f in fonts:
        if not f.has_to_unicode and f.subtype in {"Type0", "Type3"}:
            add(
                "error",
                "font_no_tounicode",
                f"The font {f.name} doesn't say which letters it draws, so its text may come out "
                "garbled.",
            )
    if pages > 2:
        add("warning", "long_resume", f"{pages} pages long. One or two is usual.")
    return flags


def run_ats_test(
    pdf_path: Path,
    resume: ResumeDocument,
    settings: Settings,
    *,
    jd_text: str | None = None,
    jd_source: str = "request",
) -> ATSReport:
    fonts: list[FontInfo] = []
    page_count = 0
    try:
        reader = PdfReader(pdf_path)
        page_count = len(reader.pages)
        fonts = inspect_fonts(reader)
    except Exception:
        # Malformed PDFs are captured by the extractors and fail the report instead of 500ing.
        pass
    keywords = jd_keywords(jd_text, resume) if jd_text else None
    engines = [
        _run_engine(name, pdf_path, resume, settings, keywords, jd_source) for name in EXTRACTORS
    ]
    flags = _flags(engines, fonts, page_count)
    return ATSReport(
        generated_at=datetime.now(UTC),
        pdf_sha256=sha256_file(pdf_path),
        page_count=page_count,
        fonts=fonts,
        engines=engines,
        flags=flags,
        passed=not any(f.severity == "error" for f in flags),
    )
