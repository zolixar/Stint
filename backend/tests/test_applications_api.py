from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi.testclient import TestClient


def _create(client: TestClient, **fields: Any) -> dict[str, Any]:
    res = client.post("/api/applications", json={"company": "Acme", "role": "Backend", **fields})
    assert res.status_code == 201, res.text
    body: dict[str, Any] = res.json()
    return body


def test_create_saved_application(client: TestClient) -> None:
    app = _create(client, archived_jd_markdown="# Backend\nPython and Kafka.")
    assert app["status"] == "Saved"
    assert app["applied_at"] is None
    assert app["jd_first_seen_at"] is not None  # stamped when a JD is archived
    assert app["version_count"] == 0


def test_moving_past_saved_stamps_applied_at(client: TestClient) -> None:
    app = _create(client)
    res = client.patch(f"/api/applications/{app['id']}", json={"status": "Applied"})
    assert res.status_code == 200
    applied_at = res.json()["applied_at"]
    assert applied_at is not None
    # Later stages keep the original applied date.
    later = client.patch(f"/api/applications/{app['id']}", json={"status": "Interview"}).json()
    assert later["applied_at"] == applied_at and later["status"] == "Interview"


def test_filter_by_status(client: TestClient) -> None:
    _create(client, company="A")
    _create(client, company="B", status="Applied")
    applied = client.get("/api/applications", params={"status": "Applied"}).json()
    assert [a["company"] for a in applied] == ["B"]
    assert client.get("/api/applications", params={"status": "Nope"}).status_code == 422


def test_naive_datetimes_are_rejected(client: TestClient) -> None:
    res = client.post(
        "/api/applications",
        json={"company": "A", "role": "B", "next_follow_up_at": "2027-01-01T09:00:00"},
    )
    assert res.status_code == 422
    ok = _create(client, next_follow_up_at="2027-01-01T09:00:00+01:00")
    assert datetime.fromisoformat(ok["next_follow_up_at"]).utcoffset() is not None


def test_application_with_versions_cannot_be_deleted(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    app = _create(client)
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]
    client.post("/api/resumes/versions", json={"master_id": mid, "job_application_id": app["id"]})
    assert client.get(f"/api/applications/{app['id']}").json()["version_count"] == 1
    listed = client.get("/api/resumes/versions", params={"job_application_id": app["id"]}).json()
    assert len(listed) == 1
    assert client.delete(f"/api/applications/{app['id']}").status_code == 409

    other = _create(client, company="Gone")
    assert client.delete(f"/api/applications/{other['id']}").status_code == 204
    assert client.get(f"/api/applications/{other['id']}").status_code == 404
