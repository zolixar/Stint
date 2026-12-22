"""Detect local binaries and fail with actionable install instructions instead of crashing."""

from __future__ import annotations

import platform
import shutil
import subprocess
from dataclasses import dataclass
from typing import Literal

from app.config import Settings

ToolName = Literal["typst", "pdftotext", "ollama"]

_INSTALL_HINTS: dict[ToolName, dict[str, str]] = {
    "typst": {
        "Darwin": "brew install typst",
        "Linux": "cargo install --locked typst-cli  (or your distro package / https://github.com/typst/typst/releases)",
        "Windows": "winget install --id Typst.Typst",
    },
    "pdftotext": {
        "Darwin": "brew install poppler",
        "Linux": "sudo apt install poppler-utils  (or: dnf install poppler-utils)",
        "Windows": "choco install poppler",
    },
    "ollama": {
        "Darwin": "brew install ollama  (or https://ollama.com/download)",
        "Linux": "curl -fsSL https://ollama.com/install.sh | sh",
        "Windows": "winget install Ollama.Ollama",
    },
}

_REQUIRED_FOR: dict[ToolName, str] = {
    "typst": "compiling resumes to PDF",
    "pdftotext": "the third (optional) ATS extraction engine",
    "ollama": "local model tailoring",
}

_VERSION_ARGS: dict[ToolName, list[str]] = {
    "typst": ["--version"],
    "pdftotext": ["-v"],
    "ollama": ["--version"],
}


def install_hint(tool: ToolName) -> str:
    hints = _INSTALL_HINTS[tool]
    return hints.get(platform.system(), hints["Linux"])


class ToolMissingError(RuntimeError):
    def __init__(self, tool: ToolName, configured: str) -> None:
        self.tool = tool
        self.install_hint = install_hint(tool)
        super().__init__(
            f"`{configured}` was not found on PATH; it is needed for {_REQUIRED_FOR[tool]}. "
            f"Install it with: {self.install_hint}"
        )


@dataclass(frozen=True, slots=True)
class ToolStatus:
    name: ToolName
    available: bool
    path: str | None
    version: str | None
    required_for: str
    install_hint: str


def _configured_bin(tool: ToolName, settings: Settings) -> str:
    if tool == "typst":
        return settings.typst_bin
    if tool == "pdftotext":
        return settings.pdftotext_bin
    return "ollama"


def resolve(tool: ToolName, settings: Settings) -> str:
    """Return an absolute path to ``tool`` or raise :class:`ToolMissingError`."""
    configured = _configured_bin(tool, settings)
    path = shutil.which(configured)
    if path is None:
        raise ToolMissingError(tool, configured)
    return path


def status(tool: ToolName, settings: Settings) -> ToolStatus:
    path = shutil.which(_configured_bin(tool, settings))
    version: str | None = None
    if path is not None:
        try:
            proc = subprocess.run(
                [path, *_VERSION_ARGS[tool]],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
            )
            first = (proc.stdout or proc.stderr).strip().splitlines()
            version = first[0] if first else None
        except (OSError, subprocess.TimeoutExpired):
            version = None
    return ToolStatus(
        name=tool,
        available=path is not None,
        path=path,
        version=version,
        required_for=_REQUIRED_FOR[tool],
        install_hint=install_hint(tool),
    )


def all_statuses(settings: Settings) -> list[ToolStatus]:
    tools: list[ToolName] = ["typst", "pdftotext"]
    if settings.llm_provider == "ollama":
        tools.append("ollama")
    return [status(t, settings) for t in tools]
