"""Typst compiler wrapper: validated resume JSON + template -> PDF.

Compilation runs in a throwaway directory used as Typst's ``--root``, so the template can
read only the data file we hand it. Only Typst's embedded fonts are used, which makes the
output identical across machines; with a fixed ``creation_timestamp`` it is byte-identical.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pypdf import PdfReader

from app.config import Settings
from app.errors import StintError
from app.models import ResumeVersion
from app.schemas.resume import ResumeDocument
from app.services.io import atomic_move_file
from app.services.toolchain import resolve

TEMPLATES = Path(__file__).resolve().parent.parent / "templates"
DEFAULT_TEMPLATE = TEMPLATES / "resume.typ"
BRIEF_TEMPLATE = TEMPLATES / "brief.typ"


class CompileError(StintError):
    code = "compile_failed"
    status_code = 422

    def __init__(self, diagnostics: str) -> None:
        self.diagnostics = diagnostics
        super().__init__("Typst could not compile this resume.", {"diagnostics": diagnostics})
        self.add_note(diagnostics)  # so a traceback shows them too


@dataclass(frozen=True, slots=True)
class CompileResult:
    pdf_path: Path
    sha256: str
    page_count: int
    duration_ms: int


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


def compile_resume(
    resume: ResumeDocument,
    out_pdf: Path,
    settings: Settings,
    *,
    template: Path = DEFAULT_TEMPLATE,
    creation_timestamp: int | None = None,
) -> CompileResult:
    return compile_typst(
        resume.model_dump(mode="json"),
        out_pdf,
        settings,
        template=template,
        creation_timestamp=creation_timestamp,
    )


def pdf_name(person: str, company: str | None) -> str:
    """What a recruiter sees, such as ``Jordan-Rivera-Resume-Quayside-Payments.pdf``."""
    title = f"{person} Resume {company or ''}"
    return "-".join(re.findall(r"[^\W_]+", re.sub(r"['’]", "", title)))[:120] + ".pdf"


def compile_and_record(version: ResumeVersion, settings: Settings) -> CompileResult:
    """Compile a stored version and record the PDF on it. The same version always gives the
    same bytes; if they did change, the earlier test report was about another file."""
    result = compile_resume(
        ResumeDocument.model_validate(version.tailored_json),
        settings.pdf_dir / f"version-{version.id}.pdf",
        settings,
        creation_timestamp=int(version.created_at.timestamp()),
    )
    if result.sha256 != version.pdf_sha256:
        version.ats_score_json = None
    version.compiled_pdf_path = settings.portable(result.pdf_path)
    version.pdf_sha256 = result.sha256
    return result


def compile_typst(
    data: dict[str, Any],
    out_pdf: Path,
    settings: Settings,
    *,
    template: Path,
    creation_timestamp: int | None = None,
) -> CompileResult:
    """Compile any template that reads its JSON from ``sys.inputs.data``."""
    typst = resolve("typst", settings)
    if not template.is_file():
        raise CompileError(f"template not found: {template}")

    out_pdf.parent.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="stint-typst-") as tmp:
        root = Path(tmp)
        shutil.copyfile(template, root / "main.typ")
        (root / "data.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp_pdf = root / "out.pdf"
        cmd = [
            typst,
            "compile",
            "--root",
            str(root),
            "--ignore-system-fonts",
            "--diagnostic-format",
            "short",
            "--input",
            "data=data.json",
        ]
        if creation_timestamp is not None:
            cmd += ["--creation-timestamp", str(creation_timestamp)]
        cmd += [str(root / "main.typ"), str(tmp_pdf)]

        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=settings.compile_timeout_s,
            )
        except subprocess.TimeoutExpired as exc:
            raise CompileError(f"typst timed out after {settings.compile_timeout_s}s") from exc
        except OSError as exc:
            raise CompileError(f"typst could not be started: {exc}") from exc
        if proc.returncode != 0 or not tmp_pdf.is_file():
            diagnostics = (proc.stderr or proc.stdout).replace(str(root) + "/", "")
            raise CompileError(diagnostics.strip() or f"typst exited with {proc.returncode}")
        # Checked before it takes the place of the PDF that was there.
        try:
            page_count = len(PdfReader(tmp_pdf).pages)
        except Exception as exc:  # pypdf raises many kinds of errors on a damaged file
            raise CompileError(f"typst wrote a PDF that can't be read: {exc}") from exc
        sha256 = sha256_file(tmp_pdf)
        atomic_move_file(tmp_pdf, out_pdf)

    return CompileResult(
        pdf_path=out_pdf,
        sha256=sha256,
        page_count=page_count,
        duration_ms=round((time.perf_counter() - started) * 1000),
    )
