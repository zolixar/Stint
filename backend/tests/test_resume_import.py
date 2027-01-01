"""Importing a resume PDF: the seed resume, laid out in different ways, comes back as itself."""

from __future__ import annotations

import copy
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter

from app.config import Settings
from app.schemas.resume import ResumeDocument
from app.services.compiler import compile_resume, compile_typst
from app.services.resume_import import (
    _basics,
    _Dates,
    _dates,
    _entries,
    _languages,
    _Line,
    _marks,
    _read,
    _Run,
    _urls,
    read_resume_pdf,
)

from .conftest import FIXTURES, requires_typst

LAYOUTS = ["company-first", "sidebar", "plain", "builder"]


def _layout_pdf(resume: dict[str, Any], layout: str, settings: Settings, tmp_path: Path) -> bytes:
    out = tmp_path / f"{layout}.pdf"
    compile_typst({**resume, "layout": layout}, out, settings, template=FIXTURES / "layouts.typ")
    return out.read_bytes()


def _without_ids(node: Any) -> Any:
    """Ids and tags aren't printed, so a PDF can't bring them back."""
    if isinstance(node, dict):
        return {k: _without_ids(v) for k, v in node.items() if k not in ("id", "tags")}
    return [_without_ids(item) for item in node] if isinstance(node, list) else node


@requires_typst
def test_a_pdf_made_by_stint_comes_back_whole(
    volunteer_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    original = ResumeDocument.model_validate(volunteer_json)
    pdf = tmp_path / "resume.pdf"
    compile_resume(original, pdf, settings)

    imported = read_resume_pdf(pdf.read_bytes())

    assert imported.unplaced == []
    assert _without_ids(imported.resume) == _without_ids(original.model_dump(mode="json"))
    ResumeDocument.model_validate(imported.resume)  # ids are valid and unique too


@requires_typst
@pytest.mark.parametrize("layout", LAYOUTS)
def test_other_layouts_keep_every_job_and_bullet(
    seed_json: dict[str, Any], settings: Settings, tmp_path: Path, layout: str
) -> None:
    imported = read_resume_pdf(_layout_pdf(seed_json, layout, settings, tmp_path)).resume

    basics = imported["basics"]
    for key in ("name", "email", "phone", "location"):
        assert basics[key] == seed_json["basics"][key]

    def jobs(resume: dict[str, Any]) -> list[tuple[Any, ...]]:
        return [
            (
                *(j[k] for k in ("company", "position", "start_date", "end_date")),
                [h["text"] for h in j["highlights"]],
            )
            for j in resume["experience"]
        ]

    assert jobs(imported) == jobs(seed_json)
    school = imported["education"][0]
    assert (school["institution"], school["study_type"], school["area"]) == (
        "University of Texas at Austin",
        "B.S.",
        "Computer Science",
    )
    skills = [k for g in imported["skills"] for k in g["keywords"]]
    listed = [k for g in seed_json["skills"] for k in g["keywords"]]
    assert skills[: len(listed)] == listed
    assert "•" not in str(imported)
    ResumeDocument.model_validate(imported)


@requires_typst
def test_details_that_depend_on_the_layout(
    seed_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    first, sidebar, plain, builder = (
        read_resume_pdf(_layout_pdf(seed_json, layout, settings, tmp_path)) for layout in LAYOUTS
    )
    # Links behind a word such as "GitHub", and a project's tech beside its name.
    assert [p["url"] for p in first.resume["basics"]["profiles"]] == [
        p["url"] for p in seed_json["basics"]["profiles"]
    ]
    assert [p["keywords"] for p in first.resume["projects"]] == [
        p["keywords"] for p in seed_json["projects"]
    ]
    assert [j["location"] for j in first.resume["experience"]] == ["Remote", "Austin, TX"]
    # A section Stint has no place for is handed back, not dropped or mixed into a job.
    assert sidebar.unplaced == ["Certifications: Certified Kubernetes Administrator, 2024"]
    assert plain.resume["basics"]["summary"] == seed_json["basics"]["summary"]
    # Bullets drawn as specks still belong to their project, and columns are read one by one.
    assert [[h["text"] for h in p["highlights"]] for p in builder.resume["projects"]] == [
        [h["text"] for h in p["highlights"]] for p in seed_json["projects"]
    ]
    groups = [(g["name"], g["keywords"]) for g in builder.resume["skills"]]
    assert [name for name, _ in groups] == ["Languages", "Backend", "Infrastructure", "Languages"]
    assert groups[-1][1] == [
        "Arabic (Native/Bilingual)",
        "English (Fluent)",
        "French (Fluent)",
        "Turkish (Conversational)",
    ]
    assert builder.unplaced == []


@requires_typst
def test_missing_details_stay_empty(
    seed_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    """Nothing is guessed: what the PDF doesn't say is left for the user to fill in."""
    resume = copy.deepcopy(seed_json)
    resume["basics"]["email"] = "-"
    resume["education"][0]["study_type"] = ""
    imported = read_resume_pdf(_layout_pdf(resume, "company-first", settings, tmp_path)).resume
    assert imported["basics"]["email"] == ""


@pytest.mark.parametrize(
    ("text", "start", "end"),
    [
        ("Mar 2023 – Present", "2023-03", None),
        ("September 2019 to March 2020", "2019-09", "2020-03"),
        ("06/2020 - 02/2023", "2020-06", "2023-02"),
        ("2020-06 – 2023-02", "2020-06", "2023-02"),
        ("Jun – Aug 2023", "2023-06", "2023-08"),
        ("2016 – 2020", "2016", "2020"),
        ("Since Jan. 2024", "2024-01", None),
        ("Summer 2022", None, "2022"),
        ("Expected May 2027", None, "2027-05"),
    ],
)
def test_dates_people_write(text: str, start: str | None, end: str | None) -> None:
    dates, rest = _dates(f"Acme ({text})")
    assert dates == _Dates(start, end)
    assert rest == "Acme"


def test_numbers_that_are_not_dates() -> None:
    assert _dates("Served 2020 requests/2019x and v2.2021")[0] == _Dates(None, "2020")
    assert _dates("Handled 12000 events, port 20201")[0] is None


@pytest.mark.parametrize(
    ("lines", "languages"),
    [
        (["English (native), French (B2)"], ["English (native)", "French (B2)"]),
        (["English: Native, French: B2"], ["English (Native)", "French (B2)"]),
        (["• English", "• French"], ["English", "French"]),
        # LinkedIn puts the level on a line of its own.
        (
            ["English", "Native or bilingual proficiency", "French", "Limited working proficiency"],
            ["English (Native or bilingual proficiency)", "French (Limited working proficiency)"],
        ),
    ],
)
def test_languages_people_list(lines: list[str], languages: list[str]) -> None:
    assert _languages(lines) == languages


@requires_typst
def test_import_endpoint_saves_nothing(
    client: TestClient, seed_resume: ResumeDocument, settings: Settings, tmp_path: Path
) -> None:
    pdf = tmp_path / "resume.pdf"
    compile_resume(seed_resume, pdf, settings)
    headers = {"Content-Type": "application/pdf"}

    res = client.post("/api/master-resumes/import", content=pdf.read_bytes(), headers=headers)
    assert res.status_code == 200, res.text
    assert res.json()["resume"]["basics"]["name"] == "Jordan Rivera"
    assert client.get("/api/master-resumes").json() == []


def test_unreadable_files_say_what_to_do(client: TestClient, tmp_path: Path) -> None:
    def post(data: bytes) -> str:
        res = client.post(
            "/api/master-resumes/import", content=data, headers={"Content-Type": "application/pdf"}
        )
        assert res.status_code == 422, res.text
        message: str = res.json()["message"]
        return message

    assert "isn't a PDF" in post(b"PK\x03\x04 a Word file")
    assert "couldn't be read" in post(b"%PDF-1.7 but broken")
    assert "10 MB" in post(b"%PDF-" + b"0" * 10_000_001)

    blank = PdfWriter()
    blank.add_blank_page(width=612, height=792)
    blank.write(tmp_path / "scan.pdf")
    assert "no text in it" in post((tmp_path / "scan.pdf").read_bytes())

    locked = PdfWriter(clone_from=PdfReader(tmp_path / "scan.pdf"))
    locked.encrypt("secret", algorithm="RC4-128")
    locked.write(tmp_path / "locked.pdf")
    assert "locked with a password" in post((tmp_path / "locked.pdf").read_bytes())


# --------------------------------------------------------------------------- one line at a time


def _ln(text: str, x: float = 50, *, font: str = "Body", size: float = 10, end: float = 300) -> Any:
    """A line of text; " >> " is a wide gap."""
    first, *rest = text.split(" >> ")
    runs = [_Run(first, font, size, ""), *(_Run(r, font, size, "wide") for r in rest)]
    return _Line(tuple(runs), x, end, 0, ())


def _job(*bullets: Any) -> list[Any]:
    return [_ln("Engineer, Acme >> Jan 2020 – Mar 2021", font="Bold", end=500), *bullets]


@pytest.mark.parametrize("wrapped", ["for the 2024 launch", "from 2019 to 2021 in three regions"])
def test_a_year_in_a_wrapped_bullet_stays_in_the_bullet(wrapped: str) -> None:
    lines = _job(_ln("• Rebuilt the billing service", 60, end=490), _ln(wrapped, 70))
    [entry] = _entries(lines, "Body")
    assert entry.bullets == [f"Rebuilt the billing service {wrapped}"]


@pytest.mark.parametrize("header", ["Analyst, Corvid 2018 – 2019", "Analyst, Corvid >> 2018"])
def test_a_date_still_opens_the_next_job(header: str) -> None:
    lines = _job(_ln("• Rebuilt the billing service", 60, end=490), _ln(header, 50, end=490))
    assert len(_entries(lines, "Body")) == 2


@pytest.mark.parametrize(
    ("line", "score", "courses", "left"),
    [
        ("GPA: 3.8/4.0 | Relevant Coursework: OS, DB", "GPA: 3.8/4.0", ["OS", "DB"], ""),
        ("Relevant Coursework: OS, DB | GPA: 3.8", "GPA: 3.8", ["OS", "DB"], ""),
        ("Cumulative GPA: 3.8 out of 4.0", "GPA: 3.8 out of 4.0", [], ""),
        ("GPA 3.8, Dean's List", "GPA 3.8", [], "Dean's List"),
        ("Courses: OS, DB | Dean's List", None, ["OS", "DB"], "Dean's List"),
        ("Dean's List | Courses: OS, DB", None, ["OS", "DB"], "Dean's List"),
        ("Captain of the chess team", None, [], "Captain of the chess team"),
    ],
)
def test_everything_beside_a_grade_is_kept(
    line: str, score: str | None, courses: list[str], left: str
) -> None:
    assert _marks(line) == (score, courses, left)


def test_headings_inside_a_section_do_not_end_it() -> None:
    def title(text: str) -> Any:
        return _ln(text.upper(), font="Bold", size=13)

    def label(text: str) -> Any:
        return _ln(text, font="Bold")

    lines = [
        title("Experience"),
        *_job(_ln("• Built it", 60)),
        label("Internships"),
        *_job(_ln("• Fixed it", 60)),
        title("Skills"),
        label("Languages"),
        _ln("Python, Go"),
        label("Tools"),
        _ln("Docker, Git"),
        title("Languages"),
        _ln("French (B2)"),
    ]
    resume = _read(lines, 1).resume
    assert [len(j["highlights"]) for j in resume["experience"]] == [1, 1]
    assert [(g["name"], g["keywords"]) for g in resume["skills"]] == [
        ("Languages", ["Python", "Go"]),
        ("Tools", ["Docker", "Git"]),
        ("Languages", ["French (B2)"]),
    ]


def test_empty_labels_and_broken_links_are_ignored() -> None:
    header = [_ln("Jordan Rivera", size=20), _ln("Email:"), _ln("Backend engineer")]
    header.append(replace(_ln("Website"), links=("https://[::1", "https://jordan.example")))
    basics, _ = _basics(header, [])
    assert basics["label"] == "Backend engineer" and basics["url"] == "https://jordan.example"


@requires_typst
def test_a_company_link_is_kept_and_unread_pages_are_mentioned(
    volunteer_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    volunteer_json["experience"][0]["url"] = "https://ledgerline.example"
    volunteer_json["volunteering"][0]["url"] = "https://library.example"
    pdf = tmp_path / "resume.pdf"
    compile_resume(ResumeDocument.model_validate(volunteer_json), pdf, settings)
    imported = read_resume_pdf(pdf.read_bytes())
    assert imported.resume["experience"][0]["url"] == "https://ledgerline.example"
    assert imported.resume["volunteering"][0]["url"] == "https://library.example"

    writer = PdfWriter(clone_from=PdfReader(pdf))
    while len(writer.pages) < 10:
        writer.add_blank_page(width=612, height=792)
    writer.write(pdf)
    unread = read_resume_pdf(pdf.read_bytes()).unplaced
    assert unread == ["Only the first 8 pages were read: pages 9 to 10 weren't."]


def test_a_large_upload_is_stopped_early(client: TestClient) -> None:
    sent: list[int] = []

    def body() -> Any:
        for i in range(100):
            sent.append(i)
            yield b"%PDF-" + b"0" * 1_000_000

    res = client.post("/api/master-resumes/import", content=body())
    assert res.status_code == 422 and "10 MB" in res.json()["message"]


def test_an_address_in_capitals_is_read_whole() -> None:
    assert _urls("See HTTPS://jordan.example/Work, and github.com/jordan") == (
        ["HTTPS://jordan.example/Work", "https://github.com/jordan"],
        "See , and",
    )
