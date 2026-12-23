from __future__ import annotations

import copy
import json
import os
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.schemas.resume import ResumeDocument
from app.services.email.tokens import MemoryTokenStore

BACKEND = Path(__file__).resolve().parent.parent
SEED_PATH = BACKEND / "seed" / "seed_resume.json"
FIXTURES = Path(__file__).resolve().parent / "fixtures"

requires_typst = pytest.mark.skipif(
    shutil.which("typst") is None, reason="typst not installed (brew install typst)"
)
requires_pdftotext = pytest.mark.skipif(
    shutil.which("pdftotext") is None, reason="pdftotext not installed (brew install poppler)"
)


@pytest.fixture(autouse=True)
def isolate_local_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    # A developer's STINT_DATABASE_URL would override even a temporary data_dir.
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    for key in tuple(os.environ):
        if key.upper().startswith("STINT_"):
            monkeypatch.delenv(key)


@pytest.fixture
def seed_json() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    return data


@pytest.fixture
def seed_resume(seed_json: dict[str, Any]) -> ResumeDocument:
    return ResumeDocument.model_validate(seed_json)


@pytest.fixture
def volunteer_json(seed_json: dict[str, Any]) -> dict[str, Any]:
    """The seed resume with a Volunteering section: one role with a bullet, one without."""
    data = copy.deepcopy(seed_json)
    data["volunteering"] = [
        {
            "id": "vol.library",
            "organization": "City Library",
            "position": "Coding tutor",
            "location": "Austin, TX",
            "start_date": "2019-09",
            "end_date": "2020-03",
            "highlights": [
                {"id": "vol.library.1", "text": "Taught a weekly beginner class for 12 adults."}
            ],
        },
        {
            "id": "vol.club",
            "organization": "Robotics Club",
            "position": "Founding member",
            "start_date": "2017-09",
            "end_date": "2019-09",
        },
    ]
    return data


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    # Tests never touch the real keychain, network-backed LLMs or the background mail loop.
    return Settings(data_dir=tmp_path / "stint-data", email_sync_interval_min=0)


@pytest.fixture
def token_store() -> MemoryTokenStore:
    return MemoryTokenStore()


def local_client(app: FastAPI) -> TestClient:
    """Sends a local Host like a browser does. The engine refuses TestClient's "testserver"."""
    return TestClient(app, base_url="http://127.0.0.1:8000")


@pytest.fixture
def client(settings: Settings, token_store: MemoryTokenStore) -> Iterator[TestClient]:
    with local_client(create_app(settings, token_store)) as c:
        yield c
