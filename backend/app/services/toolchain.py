"""Detect local binaries and fail with actionable install instructions instead of crashing."""

from __future__ import annotations

import platform
import shutil
import subprocess
from dataclasses import dataclass
from typing import Literal

from app.config import Settings
from app.errors import StintError
from app.schemas.api import ToolStatusRead

ToolName = Literal["typst", "pdftotext", "ollama"]


@dataclass(frozen=True)
class Tool:
    required_for: str
    version_flag: str
    install: dict[str, str]
    """Command by operating system. Anything unlisted gets the Linux one."""


TOOLS: dict[ToolName, Tool] = {
    "typst": Tool(
        "compiling resumes to PDF",
        "--version",
        {
            "Darwin": "brew install typst",
            "Linux": "cargo install --locked typst-cli  (or your distro package / "
            "https://github.com/typst/typst/releases)",
            "Windows": "winget install --id Typst.Typst",
        },
    ),
    "pdftotext": Tool(
        "the third (optional) ATS extraction engine",
        "-v",
        {
            "Darwin": "brew install poppler",
            "Linux": "sudo apt install poppler-utils  (or: dnf install poppler-utils)",
            "Windows": "choco install poppler",
        },
    ),
    "ollama": Tool(
        "local model tailoring",
        "--version",
        {
            "Darwin": "brew install ollama  (or https://ollama.com/download)",
            "Linux": "curl -fsSL https://ollama.com/install.sh | sh",
            "Windows": "winget install Ollama.Ollama",
        },
    ),
}


def install_hint(tool: ToolName) -> str:
    hints = TOOLS[tool].install
    return hints.get(platform.system(), hints["Linux"])


class ToolMissingError(StintError):
    code = "tool_missing"
    status_code = 424

    def __init__(self, tool: ToolName, configured: str) -> None:
        self.tool = tool
        hint = install_hint(tool)
        super().__init__(
            f"`{configured}` was not found on PATH; it is needed for {TOOLS[tool].required_for}. "
            f"Install it with: {hint}",
            {"tool": tool, "install_hint": hint},
        )


def _configured_bin(tool: ToolName, settings: Settings) -> str:
    return {"typst": settings.typst_bin, "pdftotext": settings.pdftotext_bin}.get(tool, tool)


def resolve(tool: ToolName, settings: Settings) -> str:
    """Return an absolute path to ``tool`` or raise :class:`ToolMissingError`."""
    configured = _configured_bin(tool, settings)
    path = shutil.which(configured)
    if path is None:
        raise ToolMissingError(tool, configured)
    return path


def _version(tool: ToolName, path: str) -> str | None:
    try:
        proc = subprocess.run(
            [path, TOOLS[tool].version_flag],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    lines = (proc.stdout or proc.stderr).strip().splitlines()
    return lines[0] if lines else None


def status(tool: ToolName, settings: Settings) -> ToolStatusRead:
    path = shutil.which(_configured_bin(tool, settings))
    return ToolStatusRead(
        name=tool,
        available=path is not None,
        path=path,
        version=_version(tool, path) if path else None,
        required_for=TOOLS[tool].required_for,
        install_hint=install_hint(tool),
    )


def all_statuses(settings: Settings) -> list[ToolStatusRead]:
    tools: list[ToolName] = ["typst", "pdftotext"]
    if settings.llm_provider == "ollama":
        tools.append("ollama")
    return [status(t, settings) for t in tools]
