"""Runtime settings. Everything is local by default: data lives under ``~/.stint``."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DATA_FOLDERS = frozenset({"pdfs", "library", "snapshots"})


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="STINT_", env_file=".env", extra="ignore")

    data_dir: Path = Field(default_factory=lambda: Path.home() / ".stint")
    database_url: str | None = None
    """Override for the SQLAlchemy URL. Defaults to ``sqlite:///<data_dir>/stint.db``."""

    typst_bin: str = "typst"
    pdftotext_bin: str = "pdftotext"
    compile_timeout_s: float = 60.0

    # Tailoring. Local by default: nothing leaves the machine unless you opt into a cloud key.
    llm_provider: Literal["ollama", "openai", "keywords"] = "ollama"
    ollama_url: str = "http://127.0.0.1:11434"
    ollama_model: str = "llama3.1:8b"
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-6-luna"
    openai_api_key: SecretStr | None = None
    llm_timeout_s: float = 180.0

    # Optional GitHub token: only raises the public API rate limit, never needs any scope.
    github_token: SecretStr | None = None

    # OAuth clients for read-only mail sync. You register these yourself (see README).
    gmail_client_id: str | None = None
    gmail_client_secret: SecretStr | None = None
    outlook_client_id: str | None = None
    email_sync_interval_min: int = 30
    """Background sync cadence while an account is connected; 0 turns it off."""

    # Folders the desktop app watches for exported PDFs (it sets STINT_WATCH_ENABLED=true).
    watch_enabled: bool = False
    watch_dirs: list[Path] = Field(
        default_factory=lambda: [Path.home() / "Resumes", Path.home() / "Job Applications"]
    )

    # The phone app's own HTTPS server. Off until you turn it on from the Phone page.
    mobile_host: str = "0.0.0.0"
    mobile_port: int = 8010

    @field_validator("openai_api_key", mode="after")
    @classmethod
    def _clean_api_key(cls, value: SecretStr | None) -> SecretStr | None:
        key = value.get_secret_value().strip() if value else ""
        return SecretStr(key) if key else None

    @field_validator("data_dir", "watch_dirs", mode="after")
    @classmethod
    def _expand_home(cls, value: Path | list[Path]) -> Path | list[Path]:
        """Expand ``~`` so ``STINT_WATCH_DIRS='["~/Resumes"]'`` means the home folder."""
        if isinstance(value, list):
            return [path.expanduser() for path in value]
        return value.expanduser()

    @property
    def resolved_database_url(self) -> str:
        return self.database_url or f"sqlite:///{self.data_dir / 'stint.db'}"

    @property
    def pdf_dir(self) -> Path:
        return self.data_dir / "pdfs"

    @property
    def snapshot_dir(self) -> Path:
        return self.data_dir / "snapshots"

    @property
    def mobile_dir(self) -> Path:
        """Holds the phone server's certificate, private key and on/off switch."""
        return self.data_dir / "mobile"

    def portable(self, path: Path) -> str:
        """How the database remembers a file: relative to the data folder, so moving the folder
        or renaming the home folder loses nothing."""
        if path.is_relative_to(self.data_dir):
            return path.relative_to(self.data_dir).as_posix()
        return str(path)

    def locate(self, stored: str) -> Path:
        """The file behind a path from the database. Rows from before :meth:`portable` hold the
        complete path, which is looked up again in the current data folder if it is gone."""
        path = Path(stored)
        if not path.is_absolute():
            return self.data_dir / path
        if not path.exists():
            for i, part in enumerate(path.parts):
                if part in _DATA_FOLDERS:
                    moved = self.data_dir.joinpath(*path.parts[i:])
                    if moved.exists():
                        return moved
        return path

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.pdf_dir.mkdir(parents=True, exist_ok=True)
        self.snapshot_dir.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    return Settings()
