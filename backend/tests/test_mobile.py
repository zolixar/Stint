"""The phone's API: pairing, tokens, what it exposes, offline changes and the HTTPS server."""

from __future__ import annotations

import asyncio
import hashlib
import socket
import ssl
import stat
import subprocess
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.config import Settings
from app.main import create_app
from app.models import LibraryFile, MasterResume, MobileDevice, ResumeVersion, StatusEvent
from app.services import mobile as mobile_service
from app.services.email.tokens import MemoryTokenStore
from app.services.mobile import ensure_identity, reachable_hosts
from tests.conftest import local_client

PDF = b"%PDF-1.7 exactly what was sent"
SHA = hashlib.sha256(PDF).hexdigest()


@pytest.fixture
def settings(settings: Settings) -> Settings:
    # Loopback and a free port: tests never open anything to the network.
    return settings.model_copy(update={"mobile_host": "127.0.0.1", "mobile_port": 0})


@pytest.fixture
def phone(client: TestClient) -> Iterator[TestClient]:
    app = client.app.state.mobile_app  # type: ignore[attr-defined]
    with TestClient(app, base_url="https://my-mac.local:8010") as c:
        yield c


def pair(client: TestClient, phone: TestClient, name: str = "Test iPhone") -> dict[str, str]:
    code, _ = client.app.state.mobile.pairings.issue()  # type: ignore[attr-defined]
    res = phone.post("/mobile/v1/pair", json={"code": code, "device_name": name})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


def add_application(client: TestClient, **fields: Any) -> int:
    body = {"company": "Quayside", "role": "Engineer", "status": "Applied", **fields}
    return int(client.post("/api/applications", json=body).json()["id"])


def add_pdf(client: TestClient, settings: Settings, application_id: int | None) -> Path:
    path = settings.data_dir / "library" / f"{SHA}.pdf"
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(PDF)
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            LibraryFile(
                source_path="/Users/me/Job Applications/quayside.pdf",
                sha256=SHA,
                size_bytes=len(PDF),
                stored_path=str(path),
                job_application_id=application_id,
            )
        )
        session.commit()
    return path


def events(client: TestClient) -> list[StatusEvent]:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        return list(session.exec(select(StatusEvent).order_by(StatusEvent.id)).all())  # type: ignore[arg-type]


# --------------------------------------------------------------------------- access


def test_everything_but_pairing_needs_a_token(client: TestClient, phone: TestClient) -> None:
    routes = [
        (method, route.path)
        for route in _routes(phone.app)
        for method in route.methods
        if route.path != "/mobile/v1/pair"
    ]
    assert len(routes) == 4
    for method, path in routes:
        url = path.replace("{sha256}", SHA).replace("{application_id}", "1")
        for headers in ({}, {"Authorization": "Bearer wrong"}, {"Authorization": "Basic eDp5"}):
            res = phone.request(method, url, headers=headers)
            assert res.status_code == 401, (method, path, headers)


def _routes(app: Any) -> list[APIRoute]:
    found: list[APIRoute] = []

    def walk(routes: Any) -> None:
        for r in routes:
            if isinstance(r, APIRoute):
                found.append(r)
            elif (inner := getattr(r, "original_router", None)) is not None:
                walk(inner.routes)

    walk(app.routes)
    return found


def test_phone_server_does_not_serve_the_main_api(client: TestClient, phone: TestClient) -> None:
    auth = pair(client, phone)
    for path in (
        "/api/master-resumes",
        "/api/applications",
        "/api/mobile",
        "/docs",
        "/openapi.json",
    ):
        assert phone.get(path, headers=auth).status_code == 404


def test_code_works_once_and_only_the_token_hash_is_stored(
    client: TestClient, phone: TestClient
) -> None:
    code, _ = client.app.state.mobile.pairings.issue()  # type: ignore[attr-defined]
    first = phone.post("/mobile/v1/pair", json={"code": code, "device_name": "A"})
    again = phone.post("/mobile/v1/pair", json={"code": code, "device_name": "B"})
    assert (first.status_code, again.status_code) == (200, 403)
    token = first.json()["token"]
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        (device,) = session.exec(select(MobileDevice)).all()
        assert device.token_sha256 == hashlib.sha256(token.encode()).hexdigest()


def test_code_expires_and_a_new_one_replaces_it(
    client: TestClient, phone: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    pairings = client.app.state.mobile.pairings  # type: ignore[attr-defined]
    old, _ = pairings.issue()
    new, expires_at = pairings.issue()
    assert not pairings.redeem(old)
    monkeypatch.setattr(mobile_service, "utcnow", lambda: expires_at + timedelta(seconds=1))
    assert phone.post("/mobile/v1/pair", json={"code": new, "device_name": "A"}).status_code == 403


def test_removing_a_phone_revokes_it(client: TestClient, phone: TestClient) -> None:
    kept, removed = pair(client, phone, "Kept"), pair(client, phone, "Lost")
    devices = {d["name"]: d["id"] for d in client.get("/api/mobile").json()["devices"]}
    assert client.delete(f"/api/mobile/devices/{devices['Lost']}").status_code == 204
    assert phone.get("/mobile/v1/sync", headers=removed).status_code == 401
    assert phone.get("/mobile/v1/sync", headers=kept).status_code == 200


def test_phone_can_unpair_itself(client: TestClient, phone: TestClient) -> None:
    auth = pair(client, phone)
    assert phone.delete("/mobile/v1/device", headers=auth).status_code == 204
    assert client.get("/api/mobile").json()["devices"] == []


# --------------------------------------------------------------------------- sync


def test_sync_carries_job_description_documents_and_history(
    client: TestClient, phone: TestClient, settings: Settings
) -> None:
    app_id = add_application(client, archived_jd_markdown="# The job")
    add_pdf(client, settings, app_id)
    client.patch(f"/api/applications/{app_id}", json={"status": "Interview"})
    (row,) = phone.get("/mobile/v1/sync", headers=pair(client, phone)).json()["applications"]
    assert row["description"] == "# The job"
    assert [(d["sha256"], d["name"], d["kind"]) for d in row["documents"]] == [
        (SHA, "quayside.pdf", "folder")
    ]
    assert [h["to_status"] for h in row["history"]] == ["Applied", "Interview"]


def test_sync_never_mentions_paths_on_the_mac(
    client: TestClient, phone: TestClient, settings: Settings
) -> None:
    add_pdf(client, settings, add_application(client))
    body = phone.get("/mobile/v1/sync", headers=pair(client, phone)).text
    assert "/Users/me" not in body
    assert str(settings.data_dir) not in body


def test_sync_answers_304_until_something_changes(client: TestClient, phone: TestClient) -> None:
    app_id = add_application(client)
    auth = pair(client, phone)
    etag = phone.get("/mobile/v1/sync", headers=auth).headers["etag"]
    cached = {**auth, "If-None-Match": etag}
    assert phone.get("/mobile/v1/sync", headers=cached).status_code == 304
    client.patch(f"/api/applications/{app_id}", json={"status": "OA"})
    assert phone.get("/mobile/v1/sync", headers=cached).status_code == 200
    assert client.get("/api/mobile").json()["devices"][0]["last_seen_at"] is not None


def test_same_pdf_as_version_and_file_is_listed_once(
    client: TestClient, phone: TestClient, settings: Settings, seed_json: dict[str, Any]
) -> None:
    app_id = add_application(client)
    path = add_pdf(client, settings, app_id)
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        master = MasterResume(name="M", structured_json=seed_json)
        session.add(master)
        session.flush()
        assert master.id is not None
        session.add(
            ResumeVersion(
                master_id=master.id,
                job_application_id=app_id,
                tailored_json=seed_json,
                compiled_pdf_path=str(path),
                pdf_sha256=SHA,
            )
        )
        session.commit()
    (row,) = phone.get("/mobile/v1/sync", headers=pair(client, phone)).json()["applications"]
    assert [(d["kind"], d["name"]) for d in row["documents"]] == [
        ("compiled", "Jordan-Rivera-Resume-Quayside.pdf")
    ]


def test_pdf_is_the_exact_bytes_and_only_if_linked(
    client: TestClient, phone: TestClient, settings: Settings
) -> None:
    auth = pair(client, phone)
    path = add_pdf(client, settings, None)
    url = f"/mobile/v1/pdfs/{SHA}"
    assert phone.get(url, headers=auth).status_code == 404  # belongs to no application
    file_id = client.get("/api/library/files").json()[0]["id"]
    app_id = add_application(client)
    client.patch(f"/api/library/files/{file_id}", json={"job_application_id": app_id})
    assert phone.get(url, headers=auth).content == PDF
    path.write_bytes(b"something else")
    assert phone.get(url, headers=auth).status_code == 404  # never the wrong bytes


# --------------------------------------------------------------------------- changes


def change(
    phone: TestClient, auth: dict[str, str], app_id: int, **body: Any
) -> httpx.Response | Any:
    payload = {"changed_at": datetime.now(UTC).isoformat(), **body}
    return phone.patch(f"/mobile/v1/applications/{app_id}", headers=auth, json=payload)


def test_offline_change_keeps_the_time_you_made_it(client: TestClient, phone: TestClient) -> None:
    app_id, auth = add_application(client), pair(client, phone)
    at = datetime.now(UTC) - timedelta(hours=5)
    res = change(
        phone,
        auth,
        app_id,
        changed_at=at.isoformat(),
        status="Interview",
        expected_status="Applied",
    )
    assert res.json()["status"] == "Interview"
    assert events(client)[-1].changed_at == at


def test_retrying_a_change_records_it_once(client: TestClient, phone: TestClient) -> None:
    app_id, auth = add_application(client), pair(client, phone)
    for _ in range(2):
        res = change(phone, auth, app_id, status="Interview", expected_status="Applied")
        assert res.status_code == 200
    assert [e.to_status for e in events(client)] == ["Applied", "Interview"]


def test_stale_change_is_refused(client: TestClient, phone: TestClient) -> None:
    app_id, auth = add_application(client), pair(client, phone)
    client.patch(f"/api/applications/{app_id}", json={"status": "Offer"})
    res = change(phone, auth, app_id, status="Rejected", expected_status="Applied")
    assert res.status_code == 409
    assert res.json()["detail"] == {"current": "Offer"}
    assert client.get(f"/api/applications/{app_id}").json()["status"] == "Offer"


def test_fast_phone_clock_cannot_put_a_change_in_the_future(
    client: TestClient, phone: TestClient
) -> None:
    app_id, auth = add_application(client), pair(client, phone)
    ahead = datetime.now(UTC) + timedelta(days=2)
    change(
        phone, auth, app_id, changed_at=ahead.isoformat(), status="OA", expected_status="Applied"
    )
    assert events(client)[-1].changed_at <= datetime.now(UTC)


def test_follow_up_is_set_kept_and_cleared(client: TestClient, phone: TestClient) -> None:
    app_id, auth = add_application(client), pair(client, phone)
    due = "2027-01-04T09:00:00Z"
    assert change(phone, auth, app_id, next_follow_up_at=due).json()["next_follow_up_at"] == due
    kept = change(phone, auth, app_id, status="OA", expected_status="Applied")
    assert kept.json()["next_follow_up_at"] == due
    assert change(phone, auth, app_id, next_follow_up_at=None).json()["next_follow_up_at"] is None


def test_bad_changes_are_refused(client: TestClient, phone: TestClient) -> None:
    app_id, auth = add_application(client), pair(client, phone)
    assert change(phone, auth, app_id, status="OA").status_code == 422  # no expected_status
    assert change(phone, auth, app_id, company="Renamed").status_code == 422
    assert change(phone, auth, 999, next_follow_up_at=None).status_code == 404


# --------------------------------------------------------------------------- server


def test_access_is_off_by_default_and_remembered(settings: Settings) -> None:
    def started() -> TestClient:
        return local_client(create_app(settings, MemoryTokenStore()))

    with started() as c:
        body = c.get("/api/mobile").json()
        assert (body["enabled"], body["running"], body["hosts"]) == (False, False, [])
        assert c.post("/api/mobile/pairing").status_code == 409
        assert not settings.mobile_dir.exists()  # no key until it's needed
        assert c.put("/api/mobile", json={"enabled": True}).json()["running"] is True
    with started() as c:
        assert c.get("/api/mobile").json()["running"] is True
        assert c.put("/api/mobile", json={"enabled": False}).json()["running"] is False
    with started() as c:
        assert c.get("/api/mobile").json()["running"] is False


def test_pairing_link_leads_to_an_https_server_with_the_pinned_certificate(
    client: TestClient,
) -> None:
    client.put("/api/mobile", json={"enabled": True})
    pairing = client.post("/api/mobile/pairing").json()
    url = urlparse(pairing["link"])
    query = parse_qs(url.query)
    assert (url.scheme, url.netloc, query["host"]) == ("stint", "pair", ["127.0.0.1"])
    assert len({len(row) for row in pairing["qr"]} | {len(pairing["qr"])}) == 1  # square

    port = int(query["port"][0])
    context = ssl.create_default_context()
    context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
    with (
        socket.create_connection(("127.0.0.1", port), timeout=5) as raw,
        context.wrap_socket(raw) as tls,
    ):
        der = tls.getpeercert(binary_form=True)
    assert der is not None
    assert hashlib.sha256(der).hexdigest() == query["fp"][0]

    base = f"https://127.0.0.1:{port}/mobile/v1"
    with httpx.Client(verify=context) as http:
        res = http.post(f"{base}/pair", json={"code": query["code"][0], "device_name": "Phone"})
        auth = {"Authorization": f"Bearer {res.json()['token']}"}
        assert http.get(f"{base}/sync", headers=auth).json() == {"applications": []}

    client.put("/api/mobile", json={"enabled": False})
    with pytest.raises(OSError):
        socket.create_connection(("127.0.0.1", port), timeout=1)


def test_busy_port_is_reported_and_stint_keeps_running(settings: Settings) -> None:
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        busy = settings.model_copy(update={"mobile_port": taken.getsockname()[1]})
        with local_client(create_app(busy, MemoryTokenStore())) as c:
            body = c.put("/api/mobile", json={"enabled": True}).json()
            assert body["running"] is False
            assert "STINT_MOBILE_PORT" in body["error"]
            assert c.get("/api/system/health").status_code == 200


def test_identity_is_private_and_stable(tmp_path: Path) -> None:
    first = ensure_identity(tmp_path / "mobile")
    assert stat.S_IMODE(first.key_path.stat().st_mode) == 0o600
    assert ensure_identity(tmp_path / "mobile") == first


def test_hosts_prefer_the_stable_name(monkeypatch: pytest.MonkeyPatch) -> None:
    answers = {
        ("scutil", "--get", "LocalHostName"): "my-mac",
        ("ipconfig", "getiflist"): "en4 en0",
        ("ipconfig", "getifaddr", "en0"): "192.168.1.20",
    }
    monkeypatch.setattr(mobile_service, "_output", lambda *c: answers.get(c))
    monkeypatch.setattr(mobile_service.platform, "system", lambda: "Darwin")
    assert reachable_hosts("0.0.0.0") == ["my-mac.local", "192.168.1.20"]
    assert reachable_hosts("127.0.0.1") == ["127.0.0.1"]


def test_stop_without_start_is_harmless(settings: Settings) -> None:
    asyncio.run(mobile_service.MobileServer(settings).stop())


# --------------------------------------------------------------------------- who may connect


def test_browsers_and_other_names_are_turned_away(client: TestClient, phone: TestClient) -> None:
    auth = pair(client, phone)

    def sync(**headers: str) -> int:
        return phone.get("/mobile/v1/sync", headers={**auth, **headers}).status_code

    for host in ("my-mac.local:8010", "192.168.1.20:8010", "[2001:db8::1]:8010", "127.0.0.1:8010"):
        assert sync(Host=host) == 200, host
    for host in ("evil.example", "192.168.1.20.evil.example:8010", "local", ""):
        assert sync(Host=host) == 403, host
    assert sync(Origin="https://my-mac.local:8010") == 403


def test_large_bodies_are_refused(client: TestClient, phone: TestClient) -> None:
    pair(client, phone)
    big = b'{"code": "' + b"x" * 70_000 + b'"}'
    json_type = {"Content-Type": "application/json"}
    assert phone.post("/mobile/v1/pair", content=big, headers=json_type).status_code == 413
    pieces = (big[i : i + 1000] for i in range(0, len(big), 1000))
    assert phone.post("/mobile/v1/pair", content=pieces, headers=json_type).status_code == 413


def test_guessing_ends_the_code_and_then_the_tries(client: TestClient, phone: TestClient) -> None:
    code, _ = client.app.state.mobile.pairings.issue()  # type: ignore[attr-defined]

    def attempt(value: str) -> int:
        body = {"code": value, "device_name": "A"}
        return phone.post("/mobile/v1/pair", json=body).status_code

    assert [attempt(f"guess-{i}") for i in range(5)] == [403] * 5
    assert attempt(code) == 403
    assert [attempt("guess") for _ in range(5)][-1] == 429
    # A new code starts over, once the minute has passed.
    fresh, _ = client.app.state.mobile.pairings.issue()  # type: ignore[attr-defined]
    assert client.app.state.mobile.pairings.redeem(fresh)  # type: ignore[attr-defined]


def test_simultaneous_changes_have_one_winner(client: TestClient, phone: TestClient) -> None:
    app_id, auth = add_application(client), pair(client, phone)

    def move(to: str) -> int:
        return int(change(phone, auth, app_id, status=to, expected_status="Applied").status_code)

    with ThreadPoolExecutor(4) as pool:
        codes = list(pool.map(move, ["OA", "Interview", "Offer", "Rejected"]))
    assert sorted(codes) == [200, 409, 409, 409]
    assert len(events(client)) == 2


def test_last_seen_is_not_written_every_time(client: TestClient, phone: TestClient) -> None:
    auth = pair(client, phone)

    def seen() -> Any:
        phone.get("/mobile/v1/sync", headers=auth)
        return client.get("/api/mobile").json()["devices"][0]["last_seen_at"]

    assert seen() == seen()


def test_interviews_carry_their_talking_points(
    client: TestClient, phone: TestClient, seed_json: dict[str, Any]
) -> None:
    client.post("/api/master-resumes", json={"name": "M", "structured_json": seed_json})
    jd = "Python, Kafka and Rust."
    add_application(client, status="Interview", archived_jd_markdown=jd)
    add_application(client, status="Applied", archived_jd_markdown=jd)
    rows = phone.get("/mobile/v1/sync", headers=pair(client, phone)).json()["applications"]
    points = {p["keyword"]: p for p in rows[0]["brief"]["points"]}
    assert points["Rust"] == {
        "keyword": "Rust",
        "coverage": "missing",
        "evidence": None,
        "evidences": [],
    }
    assert points["Kafka"]["coverage"] == "shown" and "Kafka" in points["Kafka"]["evidence"]
    assert rows[1]["brief"] is None and rows[1]["sample"] is False


def test_sample_applications_are_marked(client: TestClient, phone: TestClient) -> None:
    client.app.state.settings.typst_bin = "no-such-typst"  # type: ignore[attr-defined]
    client.post("/api/system/sample")
    rows = phone.get("/mobile/v1/sync", headers=pair(client, phone)).json()["applications"]
    assert len(rows) == 7 and all(r["sample"] for r in rows)


def test_phone_access_turns_off_even_when_bonjour_hangs(tmp_path: Path) -> None:
    class Stuck:
        killed = False

        def terminate(self) -> None: ...

        def kill(self) -> None:
            self.killed = True

        def wait(self, timeout: float) -> int:
            raise subprocess.TimeoutExpired("dns-sd", timeout)

    server = mobile_service.MobileServer(Settings(data_dir=tmp_path))
    stuck = Stuck()
    server._bonjour = stuck  # type: ignore[assignment]
    code, _ = server.pairings.issue()
    asyncio.run(server.stop())
    assert stuck.killed
    assert not server.pairings.redeem(code)
