from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import pytest
from pypdf import PdfReader

from app.config import Settings
from app.main import create_app
from app.schemas.resume import ResumeDocument
from app.services import compiler
from app.services.ats import normalize
from app.services.compiler import CompileError, compile_resume
from app.services.email.tokens import MemoryTokenStore
from app.services.toolchain import ToolMissingError
from tests.conftest import local_client, requires_typst


@requires_typst
def test_seed_compiles_to_one_page_pdf(
    seed_resume: ResumeDocument, settings: Settings, tmp_path: Path
) -> None:
    result = compile_resume(seed_resume, tmp_path / "out.pdf", settings)
    assert result.pdf_path.read_bytes().startswith(b"%PDF-")
    assert result.page_count == 1
    assert len(result.sha256) == 64
    meta = PdfReader(result.pdf_path).metadata
    assert meta is not None and meta.author == "Jordan Rivera"


@requires_typst
def test_compilation_is_byte_for_byte_deterministic(
    seed_resume: ResumeDocument, settings: Settings, tmp_path: Path
) -> None:
    a = compile_resume(seed_resume, tmp_path / "a.pdf", settings, creation_timestamp=1_700_000_000)
    b = compile_resume(seed_resume, tmp_path / "b.pdf", settings, creation_timestamp=1_700_000_000)
    assert a.sha256 == b.sha256


@requires_typst
def test_volunteering_is_printed_after_education(
    volunteer_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    resume = ResumeDocument.model_validate(volunteer_json)
    result = compile_resume(resume, tmp_path / "v.pdf", settings)
    text = normalize("\n".join(p.extract_text() for p in PdfReader(result.pdf_path).pages))
    in_order = [
        "university of texas at austin",
        "volunteering",
        "coding tutor, city library",
        "sep 2019 - mar 2020",
        "taught a weekly beginner class for 12 adults.",
        "founding member, robotics club",
        "skills",
    ]
    found = [text.find(s) for s in in_order[:-1]] + [text.rfind("skills")]
    assert -1 not in found
    assert found == sorted(found)


@requires_typst
def test_resume_text_is_never_evaluated_as_typst(
    seed_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    hostile = '#panic("boom") *not bold* $x^2$ <label> @ref [brackets] // not a comment'
    data = copy.deepcopy(seed_json)
    data["experience"][0]["highlights"][0]["text"] = hostile
    result = compile_resume(ResumeDocument.model_validate(data), tmp_path / "x.pdf", settings)
    extracted = "\n".join(p.extract_text() for p in PdfReader(result.pdf_path).pages)
    assert normalize(hostile) in normalize(extracted)


def test_missing_typst_gives_install_hint(seed_resume: ResumeDocument, tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path, typst_bin="typst-definitely-not-installed")
    with pytest.raises(ToolMissingError) as info:
        compile_resume(seed_resume, tmp_path / "out.pdf", settings)
    assert info.value.tool == "typst"
    assert "install" in str(info.value).lower()


def test_missing_typst_returns_424_from_api(seed_json: dict[str, Any], tmp_path: Path) -> None:
    settings = Settings(
        data_dir=tmp_path, typst_bin="typst-definitely-not-installed", email_sync_interval_min=0
    )
    with local_client(create_app(settings, MemoryTokenStore())) as client:
        mid = client.post(
            "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
        ).json()["id"]
        vid = client.post("/api/resumes/versions", json={"master_id": mid}).json()["id"]
        res = client.post(f"/api/resumes/{vid}/compile")
    assert res.status_code == 424
    body = res.json()
    assert body["error"] == "tool_missing"
    assert body["detail"]["tool"] == "typst"
    assert body["detail"]["install_hint"]


@requires_typst
def test_template_errors_surface_typst_diagnostics(
    seed_resume: ResumeDocument, settings: Settings, tmp_path: Path
) -> None:
    broken = tmp_path / "broken.typ"
    broken.write_text("#let x = (\n", encoding="utf-8")
    with pytest.raises(CompileError) as info:
        compile_resume(seed_resume, tmp_path / "out.pdf", settings, template=broken)
    assert "main.typ" in info.value.diagnostics
    assert "stint-typst-" not in info.value.diagnostics  # temp root is stripped from paths


@requires_typst
def test_a_failed_build_keeps_the_pdf_that_was_there(
    seed_resume: ResumeDocument, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    out = tmp_path / "resume.pdf"
    compile_resume(seed_resume, out, settings)
    before = out.read_bytes()

    def unreadable(_: Path) -> None:
        raise ValueError("damaged")

    monkeypatch.setattr(compiler, "PdfReader", unreadable)
    with pytest.raises(CompileError, match="could not compile"):
        compile_resume(seed_resume, out, settings)

    def cannot_start(*_: Any, **__: Any) -> None:
        raise OSError("bad CPU type")

    monkeypatch.setattr(compiler.subprocess, "run", cannot_start)
    with pytest.raises(CompileError):
        compile_resume(seed_resume, out, settings)
    assert out.read_bytes() == before


@requires_typst
def test_one_year_is_printed_once_and_old_versions_still_build(
    seed_json: dict[str, Any], settings: Settings, tmp_path: Path
) -> None:
    seed_json["education"][0] |= {"start_date": "2022", "end_date": "2022"}
    del seed_json["basics"]["summary"]
    data = ResumeDocument.model_validate(seed_json).model_dump(mode="json")
    del data["volunteering"]  # as saved before the section existed
    out = tmp_path / "resume.pdf"
    compiler.compile_typst(data, out, settings, template=compiler.DEFAULT_TEMPLATE)
    assert PdfReader(out).pages[0].extract_text().count("2022") == str(seed_json).count("2022") - 1
