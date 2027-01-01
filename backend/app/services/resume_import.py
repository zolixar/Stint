"""Read a resume PDF into a draft of the resume schema.

Rules only, no model: the file stays on this machine and nothing is made up. The draft is for
the user to check and save; importing never writes a master resume. A required field the PDF
doesn't show is left empty, and lines the rules can't place are handed back, so nothing
disappears without a word.
"""

from __future__ import annotations

import io
import logging
import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from itertools import pairwise
from typing import Any
from urllib.parse import urlsplit

import pdfplumber
from pdfminer.pdfdocument import PDFPasswordIncorrect
from pdfplumber.page import Page

from app.errors import StintError
from app.schemas.api import ImportedResume

logging.getLogger("pdfminer").setLevel(logging.ERROR)

MAX_PAGES = 8


class ResumeImportError(StintError):
    code = "import_failed"
    status_code = 422


# --------------------------------------------------------------------------- lines on the page


@dataclass(frozen=True, slots=True)
class _Word:
    text: str
    x0: float
    x1: float
    top: float
    bottom: float
    size: float
    font: str

    @property
    def middle(self) -> float:
        return (self.top + self.bottom) / 2


@dataclass(frozen=True, slots=True)
class _Run:
    """Neighbouring words in one font. ``gap`` is the space before it: none, a word space, or
    a wide one that sets a date or a place apart on the right."""

    text: str
    font: str
    size: float
    gap: str


@dataclass(frozen=True, slots=True)
class _Line:
    runs: tuple[_Run, ...]
    x0: float
    x1: float
    page: int
    links: tuple[str, ...]

    @property
    def text(self) -> str:
        return "".join((" " if r.gap else "") + r.text for r in self.runs).strip()

    @property
    def cells(self) -> list[str]:
        """The text between wide gaps, such as the columns of a table."""
        cells = [""]
        for r in self.runs:
            if r.gap == "wide":
                cells.append(r.text)
            else:
                cells[-1] += (" " if r.gap else "") + r.text
        return cells

    @property
    def size(self) -> float:
        return max(r.size for r in self.runs)

    @property
    def style(self) -> tuple[str, float, bool]:
        return self.runs[0].font, round(self.runs[0].size, 1), self.text.isupper()


_LIGATURES = str.maketrans(
    {"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "\u00a0": " "}
    | dict.fromkeys("\u00ad\u200b\u200c\u200d\ufeff", "")
)


def _words(page: Page) -> list[_Word]:
    found = page.extract_words(x_tolerance=1.5, extra_attrs=["fontname", "size"])
    return [
        _Word(text, w["x0"], w["x1"], w["top"], w["bottom"], w["size"], w["fontname"])
        for w in found
        if (text := w["text"].translate(_LIGATURES).strip())
    ]


def _gutter(words: Sequence[_Word], width: float) -> float | None:
    """Where a two-column page splits: a strip almost no word touches, with real text on both
    sides. Right-aligned dates leave a strip too, but far too few words beyond it."""
    allowed = max(3, len(words) // 100)
    empty = []
    for x in range(int(width * 0.2), int(width * 0.8), 3):
        left = sum(w.x1 <= x - 4 for w in words)
        right = sum(w.x0 >= x + 4 for w in words)
        if len(words) - left - right <= allowed and min(left, right) >= len(words) * 0.2:
            empty.append(x)
    return empty[len(empty) // 2] if empty else None


def _columns(words: list[_Word], width: float) -> list[list[_Word]]:
    """Words in blocks to read one after another: down each column, stopping at every line
    that runs across both."""
    gutter = _gutter(words, width)
    if gutter is None:
        return [words]
    bands: list[tuple[float, float]] = []
    for top, bottom in sorted((w.top, w.bottom) for w in words if w.x0 < gutter < w.x1):
        if bands and top <= bands[-1][1]:  # words of one line, set in different sizes
            bands[-1] = (bands[-1][0], max(bands[-1][1], bottom))
        else:
            bands.append((top, bottom))
    blocks: list[list[_Word]] = [[] for _ in range(3 * len(bands) + 2)]
    for w in words:
        above = sum(bottom < w.middle for _, bottom in bands)
        on_band = any(top <= w.middle <= bottom for top, bottom in bands)
        blocks[3 * above + (2 if on_band else int(w.x0 >= gutter))].append(w)
    return [b for b in blocks if b]


def _line(words: list[_Word], page: int, links: Sequence[dict[str, Any]]) -> _Line:
    words = sorted(words, key=lambda w: w.x0)
    # Some resume builders (FlowCV) draw the bullet as a speck on top of the first word.
    for speck in [w for w in words[1:3] if w.x0 < words[0].x1 and _BULLET.fullmatch(w.text)]:
        words.remove(speck)
        words.insert(0, speck)
    runs = [_Run(words[0].text, words[0].font, words[0].size, "")]
    for before, w in pairwise(words):
        space = w.x0 - before.x1
        gap = "wide" if space > max(1.6 * w.size, 14) else "word" if space > 0.12 * w.size else ""
        last = runs[-1]
        # Small capitals are one word set in two sizes, so a change of size alone doesn't split.
        if gap != "wide" and w.font == last.font:
            joined = last.text + (" " if gap else "") + w.text
            runs[-1] = _Run(joined, last.font, max(last.size, w.size), last.gap)
        else:
            runs.append(_Run(w.text, w.font, w.size, gap))
    top, bottom = min(w.top for w in words), max(w.bottom for w in words)
    x0, x1 = min(w.x0 for w in words), words[-1].x1
    on_line = [
        a["uri"]
        for a in links
        if a.get("uri")
        and top <= (a["top"] + a["bottom"]) / 2 <= bottom
        and x0 - 2 <= (a["x0"] + a["x1"]) / 2 <= x1 + 2
    ]
    return _Line(tuple(runs), x0, x1, page, tuple(dict.fromkeys(on_line)))


def _lines(page: Page, number: int) -> list[_Line]:
    lines: list[_Line] = []
    for block in _columns(_words(page), float(page.width)):
        rows: list[list[_Word]] = []
        top = bottom = 0.0
        for w in sorted(block, key=lambda w: w.top):
            if rows and top <= w.middle <= bottom:
                rows[-1].append(w)
                top, bottom = min(top, w.top), max(bottom, w.bottom)
            else:
                rows.append([w])
                top, bottom = w.top, w.bottom
        lines += [_line(row, number, page.hyperlinks) for row in rows]
    return lines


# --------------------------------------------------------------------------- vocabulary

_HEADINGS = {
    "summary": "summary, professional summary, career summary, executive summary, profile, "
    "professional profile, about, about me, objective, career objective, personal statement",
    "experience": "experience, work experience, professional experience, relevant experience, "
    "employment, employment history, work history, career history, internships, "
    "internship experience, experience and internships, industry experience",
    "projects": "projects, personal projects, selected projects, side projects, key projects, "
    "academic projects, notable projects, open source, open source projects, "
    "projects and open source",
    "education": "education, education and training, academic background, academic history, "
    "education and qualifications",
    "volunteering": "volunteering, volunteer, volunteer experience, volunteer work, "
    "volunteering experience, community involvement, community service, "
    "extracurricular activities, leadership and activities, leadership experience, activities",
    "skills": "skills, technical skills, core skills, key skills, relevant skills, technologies, "
    "tools, skills and tools, skills and technologies, tools and technologies, tech stack, "
    "core competencies, areas of expertise, languages and technologies, "
    "programming languages, technical proficiencies, skills and interests, additional skills",
    "languages": "languages, spoken languages, language skills",
    "contact": "contact, contact me, contact information, contact details, personal details, "
    "personal information, details, links",
    "other": "certifications, certificates, certifications and training, licenses, "
    "licenses and certifications, awards, honors, honors and awards, awards and honors, "
    "achievements, publications, patents, talks, conferences, interests, hobbies, "
    "hobbies and interests, references, courses, coursework, relevant coursework, "
    "additional information",
}


def _key(text: str) -> str:
    """Letters only, so "Work Experience:", "WORK EXPERIENCE" and "W O R K ..." all match."""
    plain = unicodedata.normalize("NFKD", text.lower().replace("&", "and"))
    return re.sub(r"[^a-z]", "", plain)


_SECTION_OF = {
    _key(name): section for section, names in _HEADINGS.items() for name in names.split(",")
}

_TITLE = re.compile(
    r"\b(?:engineer|developer|programmer|intern|internship|trainee|apprentice|manager|director|"
    r"lead|leader|head|chief|president|founder|co-?founder|owner|partner|analyst|scientist|"
    r"researcher|architect|designer|consultant|advisor|specialist|coordinator|administrator|"
    r"assistant|associate|officer|technician|operator|supervisor|representative|agent|teacher|"
    r"tutor|instructor|trainer|lecturer|professor|mentor|coach|editor|writer|journalist|"
    r"translator|photographer|artist|producer|accountant|auditor|nurse|pharmacist|lawyer|"
    r"paralegal|recruiter|strategist|cashier|clerk|barista|server|waiter|waitress|chef|cook|"
    r"driver|member|volunteer|organi[sz]er|ambassador|secretary|treasurer|freelancer?|"
    r"contractor|fellow|student|c[etfo]o|vp)s?\b",
    re.I,
)
_SCHOOL = re.compile(
    r"universi|colleg|school|institut|academ|polytech|politecn|\becole\b|facult|\blycee\b|"
    r"hochschule|bootcamp|conservator|\bmit\b"
)
_DEGREE = re.compile(
    r"\b(?:bachelor|master|doctor|doctorate|associate|diploma|degree|licen[cs]e|certificate|"
    r"baccalaur\w+|a-levels?|mba|ph\.?\s?d|b\.?\s?sc|m\.?\s?sc|b\.?\s?s|m\.?\s?s|b\.?\s?a|m\.?\s?a|"
    r"b\.?\s?eng|m\.?\s?eng|b\.?\s?tech|m\.?\s?tech|b\.?\s?ed|m\.?\s?ed|ll\.?\s?[bm])(?!\w)",
    re.I,
)
_SHORT_DEGREE = re.compile(
    r"(?P<type>(?:[BM]\.?\s?(?:Sc|S|A|Eng|Tech|Ed)|Ph\.?\s?D|MBA|LL\.?\s?[BM])\.?(?:\s?\(Hons\.?\))?)"
    r",?\s+(?P<area>\S.*)"
)
_COMPANY_ENDING = re.compile(r"(?i)^(?:inc|llc|ltd|limited|gmbh|corp|co|plc|ag|sas?|sarl|bv)\.?$")
_COUNTRY_NAMES = """
US, USA, United States, UK, United Kingdom, England, Scotland, Wales, Ireland, France, Germany,
Spain, Italy, Portugal, Netherlands, Belgium, Luxembourg, Switzerland, Austria, Poland, Czechia,
Czech Republic, Slovakia, Hungary, Romania, Bulgaria, Greece, Türkiye, Turkey, Cyprus, Sweden,
Norway, Denmark, Finland, Iceland, Estonia, Latvia, Lithuania, Ukraine, Russia, Serbia, Croatia,
Slovenia, Tunisia, Algeria, Morocco, Libya, Egypt, Nigeria, Ghana, Kenya, Senegal, Ivory Coast,
Ethiopia, South Africa, India, Pakistan, Bangladesh, Nepal, Sri Lanka, China, Hong Kong, Taiwan,
Japan, Korea, South Korea, Singapore, Malaysia, Indonesia, Vietnam, Thailand, Philippines,
Australia, New Zealand, Canada, Mexico, Costa Rica, Brazil, Argentina, Chile, Colombia, Peru,
Israel, Lebanon, Jordan, Saudi Arabia, UAE, United Arab Emirates, Qatar, Kuwait, Bahrain, Oman,
Iraq, Iran
"""
_COUNTRIES = frozenset(_key(name) for name in _COUNTRY_NAMES.split(","))
_NETWORKS = {
    "linkedin.com": "LinkedIn",
    "github.com": "GitHub",
    "gitlab.com": "GitLab",
    "bitbucket.org": "Bitbucket",
    "stackoverflow.com": "Stack Overflow",
    "kaggle.com": "Kaggle",
    "huggingface.co": "Hugging Face",
    "leetcode.com": "LeetCode",
    "x.com": "X",
    "twitter.com": "X",
    "medium.com": "Medium",
    "dribbble.com": "Dribbble",
    "behance.net": "Behance",
}

_BULLET = re.compile(
    r"^(?:[•◦▪▫‣⁃∙●○■□▸►➤➢✓✔❖◆◇♦·\uf0b7\uf0a7\uf0d8\uf076\uf02d\uf0fc]|\(cid:\d+\)"
    r"|[-–—*>](?=\s))\s*"
)
_SEPARATOR = re.compile(r"\s+[·–—@-]\s+|\s*[|•]\s*")
_EDGES = " \t,;|•·–—-@:"
_CONTACT_LABEL = re.compile(
    r"(?i)\b(?:address|location|based in|e-?mail|phone|mobile|tel|website)\s*:\s*"
)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE = re.compile(r"(?<![\w/.])\+?\(?\d[\d\s().\-/]{6,}\d(?!\w)")
_URL = re.compile(
    r"(?i:https?)://[^\s,;|)]+|(?<![\w@.])(?:www\.)?(?:[a-z0-9-]+\.)+"
    r"(?:com|org|net|io|dev|app|me|co|ai|xyz|tech|info|site|page|link|edu|gov|sh|so|gg|to|cc|"
    r"[a-z]{2})(?![\w.])(?:/[^\s,;|)]*)?"
)
_NOT_DOMAINS = re.compile(r"\.(?:js|ts|py|rb|rs|cs|md)$")


# --------------------------------------------------------------------------- dates

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MONTH = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
    r"sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?"
)
_YEAR = r"(?:19|20)\d{2}"
_DATE = (
    rf"(?:{_MONTH},?\s+{_YEAR}|(?:0?[1-9]|1[0-2])\s?[/.]\s?{_YEAR}|{_YEAR}-(?:0[1-9]|1[0-2])|"
    rf"(?:spring|summer|fall|autumn|winter)\s+{_YEAR}|{_YEAR})"
)
_RANGE = re.compile(
    rf"(?<![\w/.-])(?:(?P<start>{_DATE}|{_MONTH})\s*(?:-|–|—|\bto\b|\buntil\b)\s*"
    rf"(?P<end>{_DATE}|present|now|current|today|ongoing)|since\s+(?P<since>{_DATE})|"
    rf"(?:expected\s+)?(?P<only>{_DATE}))(?![\w/])(?:\s*\(?expected\)?)?",
    re.I,
)


@dataclass(frozen=True, slots=True)
class _Dates:
    start: str | None
    end: str | None


def _date(text: str | None, year: str = "") -> str | None:
    """``YYYY-MM`` or ``YYYY``. "Present" and anything open-ended is None."""
    if not text or not (found := re.search(_YEAR, text + year)):
        return None
    word = text.strip().lower()[:3]
    if word in _MONTHS:
        return f"{found.group()}-{_MONTHS.index(word) + 1:02}"
    number = re.match(r"(\d{1,2})\s?[/.]", text) or re.search(r"\d{4}-(\d{2})", text)
    return f"{found.group()}-{int(number.group(1)):02}" if number else found.group()


def _dates(text: str) -> tuple[_Dates | None, str]:
    """The first date or range in ``text``, and the text without it."""
    found = _RANGE.search(text)
    if not found:
        return None, text
    rest = f"{text[: found.start()].rstrip(' (')} {text[found.end() :].lstrip(' )')}".strip()
    if found["only"]:
        return _Dates(None, _date(found["only"])), rest
    if found["since"]:
        return _Dates(_date(found["since"]), None), rest
    # "Jun – Aug 2023": the first month belongs to the same year.
    year = re.search(_YEAR, found["end"])
    start = _date(found["start"], f" {year.group()}" if year else "")
    return _Dates(start, _date(found["end"])), rest


# --------------------------------------------------------------------------- small readers


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _join(before: str, after: str) -> str:
    """Put a wrapped line back. A hyphen at the end of a line stays: "full-" + "stack"."""
    return before + after if before.endswith("-") else f"{before} {after}"


def _split_list(text: str) -> list[str]:
    """Comma, semicolon, pipe or bullet separated items; "AWS (S3, Lambda)" stays whole."""
    items = re.split(r"\s*[,;|•·](?![^()]*\))\s*", text)
    return [item for raw in items if (item := raw.strip(_EDGES + ".")) and len(item) <= 80]


def _is_list(text: str) -> bool:
    """A run of short names, such as a tech stack, rather than a sentence."""
    items = _split_list(text)
    return len(items) >= 3 and all(len(i.split()) <= 3 for i in items) and not text.endswith(".")


def _is_prose(text: str) -> bool:
    return len(text.split()) >= 9 or text.endswith(".")


def _is_place(text: str, *, sure: bool) -> bool:
    """``sure`` wants proof ("Austin, TX", "Paris, France", "Remote"). Otherwise any short
    capitalised name will do, for spots where a place is expected."""
    if re.fullmatch(r"(?i)remote|hybrid|on-?site", text):
        return True
    parts = [p.strip() for p in text.split(",")]
    named = all(re.fullmatch(r"[^\W\d_][^\W\d_.'’ -]*(?:[.'’ -]+[^\W\d_]+)*\.?", p) for p in parts)
    if not named or len(parts) > 3 or len(text.split()) > 5 or not text[0].isupper():
        return False
    if sure:
        region = bool(re.fullmatch(r"[A-Z]{2}", parts[-1])) or _key(parts[-1]) in _COUNTRIES
        return len(parts) > 1 and region
    return not (
        _TITLE.search(text) or _SCHOOL.search(_plain(text)) or _COMPANY_ENDING.match(parts[-1])
    )


def _plain(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text.lower())
    return "".join(c for c in folded if not unicodedata.combining(c))


def _host(url: str) -> str | None:
    """The site a link leads to, or None for one so broken that it leads nowhere."""
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


def _same_url(a: str, b: str) -> bool:
    def bare(url: str) -> str:
        return re.sub(r"^(?:https?://)?(?:www\.)?|/$", "", url.lower())

    return bare(a) == bare(b)


def _urls(text: str, links: Iterable[str] = ()) -> tuple[list[str], str]:
    """Web addresses behind or written in ``text``, and the text without the written ones."""
    urls = [u for u in links if re.match(r"(?i)https?://\S+$", u) and _host(u)]
    for raw in _URL.findall(text):
        url = raw.rstrip(".")
        if _NOT_DOMAINS.search(url.split("/")[0] if "//" not in url else ""):
            continue
        url = url if "//" in url else f"https://{url}"
        if _host(url) and not any(_same_url(url, u) for u in urls):
            urls.append(url)
        text = text.replace(raw, " ")
    return urls, _clean(text)


class _Ids:
    """Short, stable, unique ids in the style of the seed resume: ``exp.acme``, ``exp.acme.1``."""

    def __init__(self) -> None:
        self._used: set[str] = set()

    def new(self, prefix: str, name: str) -> str:
        slug = re.sub(r"[^a-z0-9]+", "-", _plain(name)).strip("-")[:40].strip("-") or "entry"
        candidate, n = f"{prefix}.{slug}", 2
        while candidate in self._used:
            candidate, n = f"{prefix}.{slug}-{n}", n + 1
        self._used.add(candidate)
        return candidate


def _bullets(parent: str, texts: Iterable[str]) -> list[dict[str, Any]]:
    kept = [t for t in map(_clean, texts) if t]
    return [{"id": f"{parent}.{n}", "text": t, "tags": []} for n, t in enumerate(kept, 1)]


# --------------------------------------------------------------------------- entries


@dataclass(slots=True)
class _Entry:
    """One job, project, school or role: its opening lines and its bullets."""

    head: list[_Line] = field(default_factory=list)
    bullets: list[str] = field(default_factory=list)

    @property
    def dated(self) -> bool:
        return any(_dates(line.text)[0] for line in self.head)


@dataclass(slots=True)
class _Head:
    """An entry's opening lines, taken apart."""

    dates: _Dates | None = None
    names: list[str] = field(default_factory=list)
    """Short pieces in reading order: titles, companies, places."""
    details: list[str] = field(default_factory=list)
    """Lines that say something: a description, a tech list, courses."""
    urls: list[str] = field(default_factory=list)


def _dates_an_entry(line: _Line, marker: float) -> bool:
    """Whether a line after a bullet opens the next entry because of its date. A year in a
    wrapped sentence ("for the 2024 launch") doesn't: the date has to be a range where entries
    start, or stand apart on the right."""
    found = _RANGE.search(line.text)
    if not found or _is_prose(_dates(line.text)[1]):
        return False
    if len(line.cells) > 1 and _dates(line.cells[-1])[0] is not None:
        return True
    return not found["only"] and line.x0 <= marker + 2


def _entries(lines: Sequence[_Line], body_font: str) -> list[_Entry]:
    right_edge = max((line.x1 for line in lines), default=0)
    entries: list[_Entry] = []
    marker = 0.0
    before: _Line | None = None

    def stands_out(line: _Line) -> bool:
        font = line.runs[0].font
        return font != body_font and not re.search(r"ital|obli", font, re.I)

    for line in lines:
        text = line.text
        entry = entries[-1] if entries else _Entry()
        dated = _dates(text)[0] is not None and not _is_prose(_dates(text)[1])
        if found := _BULLET.match(text):
            if not entries:
                entries.append(entry)
            entry.bullets.append(text[found.end() :])
            marker = line.x0
        elif (
            entry.bullets
            and before
            and not _dates_an_entry(line, marker)
            and not stands_out(line)
            and (line.x0 > marker + 2 or before.x1 > right_edge - 60)
        ):
            entry.bullets[-1] = _join(entry.bullets[-1], text)
        elif not entry.head or entry.bullets or (entry.dated and (dated or stands_out(line))):
            entries.append(_Entry([line]))
        else:
            entry.head.append(line)
        before = line
    return entries


def _pieces(line: _Line) -> list[str]:
    """Split a line where the typesetting or a separator says one thing ends and another starts."""
    parts: list[str] = [""]
    for before, run in pairwise([None, *line.runs]):
        assert run is not None
        new_font = before is not None and run.font != before.font
        breaks = parts[-1].rstrip()[-1:] in tuple(",|–—·•@-") or run.text[:1] in tuple(",|–—·•@-(")
        if run.gap == "wide" or (new_font and breaks):
            parts.append(run.text)
        else:
            parts[-1] += (" " if run.gap else "") + run.text
    # Dates go first: "Mar 2023 – Present" would split on its own dash.
    undated = (_dates(part)[1] for part in parts)
    return [p for part in undated for raw in _SEPARATOR.split(part) if (p := raw.strip(_EDGES))]


def _head(entry: _Entry) -> _Head:
    head = _Head()
    for line in entry.head:
        dates, text = _dates(line.text)
        head.dates = head.dates or dates
        urls, _ = _urls(line.text, line.links)
        head.urls += [u for u in urls if not any(_same_url(u, seen) for seen in head.urls)]
        pieces = _pieces(line)
        listed = any(_is_list(piece) for piece in pieces)
        # The first line names the entry, however long it is.
        if head.names and not listed and (_is_prose(text) or re.match(r"[\w ]{3,24}:\s", text)):
            if head.details and _is_prose(head.details[-1]) and not head.details[-1].endswith("."):
                head.details[-1] = _join(head.details[-1], text)
            else:
                head.details.append(text)
            continue
        for piece in pieces:
            piece = _urls(piece)[1].strip(_EDGES)
            if _is_list(piece) and head.names:
                head.details.append(piece)
            elif piece and piece != "()":
                head.names.append(piece)
    return head


def _take(names: list[str], wanted: Callable[[str], object]) -> str | None:
    """Remove and return the first name that fits."""
    for i, name in enumerate(names):
        if wanted(name):
            return names.pop(i)
    return None


def _take_place(names: list[str], keep: int) -> str | None:
    """The place among the names, or at the end of one ("Acme, Austin, TX"), as long as
    ``keep`` names are left over."""
    if len(names) > keep:
        found = _take(names, lambda n: _is_place(n, sure=True))
        if found is None and _is_place(names[-1], sure=False):
            found = names.pop()
        if found:
            return found
    for i, name in enumerate(names):
        parts = name.split(", ")
        for size, sure in ((2, True), (1, False)):
            tail = ", ".join(parts[-size:])
            if len(parts) > size and _is_place(tail, sure=sure):
                names[i] = ", ".join(parts[:-size])
                return tail
    return None


def _role(entry: _Entry, organization: str) -> dict[str, Any]:
    """A job or a volunteer role: a position at an organization."""
    head = _head(entry)
    names = head.names
    if len(names) == 1:
        # "Software Engineer at Acme" or "Software Engineer, Acme, Austin", all in one breath.
        names[:] = [p.strip() for p in re.split(r"\s+at\s+|,", names[0], maxsplit=1)]
    place = _take_place(names, keep=2)
    position = _take(names, _TITLE.search) or (names.pop(0) if len(names) > 1 else "")
    company = names.pop(0) if names else ""
    dates = head.dates or _Dates(None, None)
    return {
        organization: company,
        "position": position,
        "location": place,
        "url": head.urls[0] if head.urls else None,
        # One date alone, such as "Summer 2022", is both the start and the end.
        "start_date": dates.start or dates.end or "",
        "end_date": dates.end,
        "highlights": [*names, *head.details, *entry.bullets],
    }


def _project(entry: _Entry) -> dict[str, Any]:
    head = _head(entry)
    name = head.names.pop(0) if head.names else ""
    if not head.names and ", " in name:
        name, rest = name.split(", ", 1)
        head.names.append(rest)
    keywords: list[str] = []
    about: list[str] = []
    for piece in head.names:
        # Two names are only a tech list beside a project: "quarry | Go, PostgreSQL".
        pair = _split_list(piece)
        if len(pair) == 2 and all(len(i.split()) == 1 and not i.islower() for i in pair):
            keywords += pair
        else:
            about.append(piece)
    for detail in head.details:
        label, _, listed = detail.rpartition(": ")
        if _is_list(listed) or (label and len(label.split()) <= 3 and not _is_prose(listed)):
            keywords += _split_list(listed)
        else:
            about.append(detail)
    dates = head.dates or _Dates(None, None)
    return {
        "name": name,
        "description": ", ".join(about) or None,
        "url": head.urls[0] if head.urls else None,
        "start_date": dates.start,
        "end_date": dates.end,
        "keywords": keywords,
        "highlights": entry.bullets,
    }


def _study(text: str) -> tuple[str, str]:
    """ "B.S. in Computer Science" is a degree and a field. What isn't said stays empty."""
    if found := re.fullmatch(r"(.+?)\s+in\s+(.+)", text):
        return found[1], found[2]
    if found := _SHORT_DEGREE.fullmatch(text):
        return found["type"], found["area"]
    first, comma, rest = text.partition(", ")
    if comma:
        return (first, rest) if _DEGREE.search(first) else (rest, first)
    return (text, "") if _DEGREE.search(text) else ("", text)


_NUMBER = r"\d+(?:[.,]\d+)?(?:\s*(?:/|out of)\s*\d+(?:[.,]\d+)?)?"
_SCORE = re.compile(
    rf"(?:c?gpa|grade|average)\s*:?\s*{_NUMBER}|{_NUMBER}\s*c?gpa|"
    r"(?:summa |magna )?cum laude|(?:first|second|upper second)[- ]class(?: honou?rs)?",
    re.I,
)
_COURSES = re.compile(
    r"(?i)(?:^|(?<=[|•;.])\s*)(?:relevant |selected |key )?"
    r"(?:courses?|coursework|modules)\s*:\s*(.+)"
)
_SCORE_WORDS = re.compile(r"(?i)\b(?:cumulative|overall|final|major|graduated|with|an?|of)\b")


def _marks(text: str) -> tuple[str | None, list[str], str]:
    """The grade and the courses in a line about a school, and whatever else it says."""
    score: str | None = None
    if found := _SCORE.search(text):
        score = found.group()
        before, after = text[: found.start()], text[found.end() :]
        text = f"{before.rstrip(_EDGES + '(')} | {after.lstrip(_EDGES + ')')}"
        if not _SCORE_WORDS.sub("", text).strip(_EDGES + "."):
            text = ""
    courses: list[str] = []
    text = text.strip(_EDGES)
    if found := _COURSES.search(text):
        listed, before = found[1], text[: found.start()]
        # "Courses: OS, Databases | Dean's List" lists two courses and something else.
        inside, bar, after = listed.partition("|")
        if bar and "," in inside:
            listed = inside
        else:
            after = ""
        courses = _split_list(listed)
        text = " | ".join(p for raw in (before, after) if (p := raw.strip(_EDGES)))
    return score, courses, text


def _school(entry: _Entry) -> tuple[dict[str, Any], list[str]]:
    head = _head(entry)
    score: str | None = None
    courses: list[str] = []
    left: list[str] = []
    for text in [*head.details, *entry.bullets]:
        found, listed, rest = _marks(text)
        if found and score:
            rest = text  # a second grade: there is one place for it, so hand it back
        score = score or found
        courses += listed
        if rest:
            left.append(rest)
    names: list[str] = []
    for name in head.names:
        if graded := _SCORE.search(name):
            score = score or graded.group()
            name = _SCORE.sub("", name).strip(_EDGES + "()")
        if name:
            names.append(name)
    if len(names) == 1 and "," in names[0]:
        names[:] = [p.strip() for p in names[0].split(",", 1)]
    place = _take_place(names, keep=2)
    school = _take(names, lambda n: _SCHOOL.search(_plain(n)))
    study = _take(names, _DEGREE.search) or (names.pop(0) if names and school else "")
    school = school or (names.pop(0) if names else "")
    study_type, area = _study(study) if study else ("", "")
    dates = head.dates or _Dates(None, None)
    return {
        "institution": school,
        "area": area,
        "study_type": study_type,
        "location": place,
        "start_date": dates.start,
        "end_date": dates.end,
        "score": score,
        "courses": courses,
    }, [*names, *left]


# --------------------------------------------------------------------------- whole sections


def _paragraph(lines: Iterable[_Line]) -> str:
    text = ""
    for line in lines:
        text = _join(text, _BULLET.sub("", line.text)) if text else _BULLET.sub("", line.text)
    return _clean(text)


def _side_by_side(line: _Line) -> list[_Line]:
    """Two groups can share a line, each with its label in the same font as the first."""
    parts: list[list[_Run]] = [[]]
    for run in line.runs:
        labelled = len({r.font for r in parts[-1]}) > 1
        if run.gap == "wide" and labelled and run.font == line.runs[0].font:
            parts.append([])
        parts[-1].append(run)
    return [replace(line, runs=tuple(part)) for part in parts]


def _skills(lines: Sequence[_Line], default: str) -> list[tuple[str, list[str]]]:
    groups: list[tuple[str, list[str]]] = []
    for line in [part for whole in lines for part in _side_by_side(whole)]:
        text = _BULLET.sub("", line.text)
        if _key(text) in _SECTION_OF:  # a label on a line of its own, such as "Languages"
            groups.append((text.strip(_EDGES), []))
            continue
        label, colon, listed = text.partition(":")
        first, *rest = line.runs
        if colon and len(label.split()) <= 5:
            groups.append((label.strip(), _split_list(listed)))
        elif rest and rest[0].font != first.font and len(first.text.split()) <= 5:
            others = " ".join(r.text for r in rest)
            groups.append((_BULLET.sub("", first.text).strip(_EDGES), _split_list(others)))
        else:
            if not groups:
                groups.append((default, []))
            # Skills set out in columns have wide gaps instead of commas.
            columns = ", ".join(_BULLET.sub("", r.text) for r in line.runs)
            groups[-1][1].extend(
                _split_list(columns if any(r.gap == "wide" for r in rest) else text)
            )
    return [(name, list(dict.fromkeys(items))) for name, items in groups if items]


_LEVEL = re.compile(
    r"(?i)(?:full |limited )?(?:professional|working)|native|bilingual|mother tongue|fluent|"
    r"proficient|advanced|(?:upper |lower )?intermediate|conversational|basic|beginner|"
    r"elementary|[abc][12]\b"
)


def _languages(cells: Iterable[str]) -> list[str]:
    """Spoken languages with how well: "Arabic — Native" and "French: B2" become
    "Arabic (Native)" and "French (B2)". A level on the next line joins the one above it."""
    found: list[str] = []
    for item in (item for cell in cells for item in _split_list(_BULLET.sub("", cell))):
        name, *level = re.split(r"\s+[–—-]\s+|\s*:\s*", item, maxsplit=1)
        if level:
            found.append(f"{name} ({level[0]})")
        elif found and "(" not in found[-1] and _LEVEL.match(item):
            found[-1] += f" ({item})"
        else:
            found.append(item)
    return found


def _basics(header: list[_Line], contact: list[_Line]) -> tuple[dict[str, Any], str]:
    """Name, headline and contact details, plus any paragraph that belongs to a summary."""
    basics: dict[str, Any] = {
        "name": "",
        "label": None,
        "email": "",
        "phone": None,
        "location": None,
        "url": None,
        "summary": None,
        "profiles": [],
    }
    urls: list[str] = []
    paragraph: list[_Line] = []
    biggest = max((line.size for line in header), default=0)
    for line in [*header, *contact]:
        runs = line.runs
        if not basics["name"] and header and line.size == biggest:
            name = " ".join(r.text for r in runs if r.size > biggest - 0.5).strip(_EDGES)
            basics["name"] = name.title() if name.isupper() else name
            runs = tuple(r for r in runs if r.size <= biggest - 0.5)
            if not runs:
                continue
        text = "  |  ".join(r.text for r in runs) if len(runs) > 1 else runs[0].text
        text = line.text if runs == line.runs and not any(r.gap == "wide" for r in runs) else text
        links = [u for u in line.links if not u.lower().startswith("mailto:")]
        text = _CONTACT_LABEL.sub("", text)
        # An address can also sit behind a word such as "Email".
        email = _EMAIL.search(text) or _EMAIL.search(" ".join(set(line.links) - set(links)))
        if email and not basics["email"]:
            basics["email"] = email.group()
        found, rest = _urls(_EMAIL.sub(" | ", text), links)
        urls += [u for u in found if not any(_same_url(u, seen) for seen in urls)]
        phone = _PHONE.search(rest)
        if phone and 7 <= len(re.sub(r"\D", "", phone.group())) <= 15:
            basics["phone"] = basics["phone"] or _clean(phone.group())
            rest = rest.replace(phone.group(), " | ")
        else:
            phone = None
        is_contact = bool(email or found or phone) or line in contact
        if not is_contact and not _is_place(rest, sure=True):
            if not rest.strip(_EDGES):
                continue  # "Email:" with nothing after it
            if basics["label"] is None and not paragraph and not rest.endswith("."):
                basics["label"] = rest
            else:
                paragraph.append(line)
            continue
        for token in re.split(r"\s*[|•·]\s*|\s{2,}", rest):
            token = token.strip(_EDGES)
            if token and basics["location"] is None and _is_place(token, sure=False):
                known = {_key(n) for n in _NETWORKS.values()}
                if _key(token) not in known | {"email", "phone", "mobile", "website", "portfolio"}:
                    basics["location"] = token
    for url in urls:
        parts = urlsplit(url)
        host = re.sub(r"^www\.", "", (parts.hostname or "").lower())
        network = next((n for h, n in _NETWORKS.items() if f".{host}".endswith(f".{h}")), None)
        if network is None and basics["url"] is None:
            basics["url"] = url
            continue
        username = parts.path.strip("/").split("/")[-1] or host
        basics["profiles"].append({"network": network or host, "username": username, "url": url})
    return basics, _paragraph(paragraph)


# Headings that also name a part of another section: spoken or programming languages among the
# skills, internships among the jobs.
_PARTS_OF = {
    "skills": {"skills", "languages"},
    "experience": {"experience"},
    "projects": {"projects"},
    "education": {"education"},
    "volunteering": {"volunteering"},
}


def _sections(lines: list[_Line], body_size: float) -> list[tuple[str, str, list[_Line]]]:
    """``(section, heading, lines)`` in reading order, starting with the header."""
    found: list[tuple[str, str, list[_Line]]] = [("header", "", [])]
    known = Counter(line.style for line in lines if _key(line.text) in _SECTION_OF)
    # A heading style that sets itself apart also gives away headings that aren't in the list.
    styles = {s for s, _ in known.most_common(1) if s[2] or s[1] >= body_size + 0.5}
    for line in lines:
        section = _SECTION_OF.get(_key(line.text))
        current = found[-1][0]
        if section in _PARTS_OF.get(current, ()) and (
            section == current or (styles and line.style not in styles)
        ):
            # Still the same section. Skills keep the line as the label of a group.
            if current == "skills":
                found[-1][2].append(line)
            continue
        if section is None and len(found) > 1 and line.style in styles:
            short = len(line.text.split()) <= 6 and not _BULLET.match(line.text)
            section = "other" if short and not _dates(line.text)[0] else None
        if section and section != found[-1][0] or section == "other":
            found.append((section, line.text.strip(_EDGES), []))
        else:
            found[-1][2].append(line)
    return found


def _is_furniture(line: _Line, name: str) -> bool:
    """Page numbers, and the name repeated at the top of later pages."""
    if re.fullmatch(r"(?i)(?:page\s*)?\d{1,2}(?:\s*(?:of|/)\s*\d{1,2})?", line.text):
        return True
    repeats_name = bool(name) and line.text.startswith(name) and len(line.text.split()) <= 8
    return line.page > 0 and repeats_name


def _read(lines: list[_Line], pages: int) -> ImportedResume:
    letters = Counter[tuple[str, float]]()
    for line in lines:
        for run in line.runs:
            letters[(run.font, round(run.size, 1))] += len(run.text)
    body_font, body_size = letters.most_common(1)[0][0]

    sections = _sections(lines, body_size)
    contact = [line for kind, _, body in sections if kind == "contact" for line in body]
    basics, lead = _basics(sections[0][2], contact)
    ids = _Ids()
    unplaced: list[str] = []
    resume: dict[str, Any] = {
        "schema_version": 1,
        "basics": basics,
        "experience": [],
        "projects": [],
        "education": [],
        "volunteering": [],
        "skills": [],
    }

    for kind, heading, found in sections[1:]:
        body = [line for line in found if not _is_furniture(line, basics["name"])]
        if kind == "summary":
            basics["summary"] = _paragraph(body) or None
        elif kind in ("skills", "languages"):
            groups = (
                _skills(body, heading.capitalize())
                if kind == "skills"
                else [(heading.capitalize(), _languages(c for ln in body for c in ln.cells))]
            )
            for name, keywords in groups:
                if not keywords:
                    continue
                group = {"id": ids.new("skills", name), "name": name, "keywords": keywords}
                resume["skills"].append(group)
        elif kind == "other":
            unplaced += [f"{heading}: {_BULLET.sub('', line.text)}" for line in body]
        elif kind in ("experience", "volunteering"):
            prefix, organization = (
                ("exp", "company") if kind == "experience" else ("vol", "organization")
            )
            for entry in _entries(body, body_font):
                role = _role(entry, organization)
                role_id = ids.new(prefix, role[organization] or role["position"])
                role["highlights"] = _bullets(role_id, role["highlights"])
                resume[kind].append({"id": role_id, **role})
        elif kind == "projects":
            for entry in _entries(body, body_font):
                project = _project(entry)
                project_id = ids.new("proj", project["name"])
                project["highlights"] = _bullets(project_id, project["highlights"])
                resume["projects"].append({"id": project_id, **project})
        elif kind == "education":
            for entry in _entries(body, body_font):
                school, left = _school(entry)
                school_id = ids.new("edu", school["institution"])
                resume["education"].append({"id": school_id, **school})
                unplaced += [f"{school['institution'] or heading}: {text}" for text in left]

    if lead and not basics["summary"]:
        basics["summary"] = lead
    elif lead:
        unplaced.append(lead)
    return ImportedResume(resume=resume, unplaced=unplaced, pages=pages)


def read_resume_pdf(data: bytes) -> ImportedResume:
    if not data.lstrip()[:5].startswith(b"%PDF"):
        raise ResumeImportError("That file isn't a PDF. Export your resume as a PDF and try again.")
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            pages = len(pdf.pages)
            lines = [ln for n, page in enumerate(pdf.pages[:MAX_PAGES]) for ln in _lines(page, n)]
    except Exception as exc:  # pdfminer raises many kinds of errors on damaged files
        # pdfplumber wraps what pdfminer raised.
        locked = any(isinstance(e, PDFPasswordIncorrect) for e in (exc, *exc.args))
        raise ResumeImportError(
            "This PDF is locked with a password. Save an unlocked copy and try again."
            if locked
            else "This PDF couldn't be read. Export it again from the app you wrote it in."
        ) from exc
    if not lines:
        raise ResumeImportError(
            "This PDF has no text in it, only pictures of text. Export it again from the app you "
            "wrote it in, or type your resume in."
        )
    draft = _read(lines, pages)
    if pages > MAX_PAGES:
        rest = (
            f"page {pages} wasn't"
            if pages == MAX_PAGES + 1
            else (f"pages {MAX_PAGES + 1} to {pages} weren't")
        )
        draft.unplaced.append(f"Only the first {MAX_PAGES} pages were read: {rest}.")
    return draft
