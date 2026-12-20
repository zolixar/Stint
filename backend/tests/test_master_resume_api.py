from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from app.db import alembic_config


def test_migrations_create_all_tables(client: TestClient) -> None:
    engine = client.app.state.engine  # type: ignore[attr-defined]
    tables = set(inspect(engine).get_table_names())
    assert {"master_resume", "resume_version", "job_application", "email_event"} <= tables
    with engine.connect() as conn:
        current = conn.execute(text("select version_num from alembic_version")).scalar()
    head = ScriptDirectory.from_config(alembic_config(str(engine.url))).get_current_head()
    assert current == head


def test_tools_endpoint_reports_every_binary(client: TestClient) -> None:
    res = client.get("/api/system/tools")
    assert res.status_code == 200
    tools = {t["name"]: t for t in res.json()}
    assert set(tools) == {"typst", "pdftotext", "ollama"}
    for t in tools.values():
        assert t["install_hint"]


def test_master_resume_crud(client: TestClient, seed_json: dict[str, Any]) -> None:
    created = client.post(
        "/api/master-resumes", json={"name": "Main", "structured_json": seed_json}
    )
    assert created.status_code == 201, created.text
    master = created.json()
    mid = master["id"]
    assert master["structured_json"]["basics"]["name"] == "Jordan Rivera"

    listing = client.get("/api/master-resumes").json()
    assert [(m["id"], m["bullet_count"]) for m in listing] == [(mid, 10)]

    edited = dict(seed_json, basics=dict(seed_json["basics"], label="Staff Engineer"))
    updated = client.put(f"/api/master-resumes/{mid}", json={"structured_json": edited})
    assert updated.status_code == 200
    assert updated.json()["structured_json"]["basics"]["label"] == "Staff Engineer"
    assert updated.json()["name"] == "Main"
    assert updated.json()["updated_at"] >= master["updated_at"]

    assert client.delete(f"/api/master-resumes/{mid}").status_code == 204
    assert client.get(f"/api/master-resumes/{mid}").status_code == 404


def test_timestamps_are_utc_aware(client: TestClient, seed_json: dict[str, Any]) -> None:
    client.post("/api/master-resumes", json={"name": "M", "structured_json": seed_json})
    listed = client.get("/api/master-resumes").json()[0]
    for key in ("created_at", "updated_at"):
        parsed = datetime.fromisoformat(listed[key])
        assert parsed.utcoffset() == timedelta(0), listed[key]


def test_invalid_resume_is_rejected(client: TestClient, seed_json: dict[str, Any]) -> None:
    bad = dict(seed_json, basics=dict(seed_json["basics"], email="nope"))
    res = client.post("/api/master-resumes", json={"name": "Bad", "structured_json": bad})
    assert res.status_code == 422


def test_master_with_versions_cannot_be_deleted(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    assert client.post("/api/resumes/versions", json={"master_id": mid}).status_code == 201
    res = client.delete(f"/api/master-resumes/{mid}")
    assert res.status_code == 409
    assert "version" in res.json()["detail"]


def test_version_is_a_snapshot_not_a_reference(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    vid = client.post("/api/resumes/versions", json={"master_id": mid}).json()["id"]
    edited = dict(seed_json, basics=dict(seed_json["basics"], name="Someone Else"))
    client.put(f"/api/master-resumes/{mid}", json={"structured_json": edited})
    version = client.get(f"/api/resumes/versions/{vid}").json()
    assert version["tailored_json"]["basics"]["name"] == "Jordan Rivera"


def test_unknown_ids_return_404(client: TestClient) -> None:
    assert client.get("/api/master-resumes/999").status_code == 404
    assert client.post("/api/resumes/versions", json={"master_id": 999}).status_code == 404
    assert client.post("/api/resumes/999/compile").status_code == 404
