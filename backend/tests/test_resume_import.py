"""Importing a resume PDF: the seed resume, laid out in different ways, comes back as itself."""

from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter

from app.config import Settings
from app.schemas.resume import ResumeDocument
from app.services.compiler import compile_resume, compile_typst
from app.services.resume_import import _Dates, _dates, _languages, read_resume_pdf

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
