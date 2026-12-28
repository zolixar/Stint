from __future__ import annotations

import json
import socket
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpcore
import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.api import applications as applications_api
from app.config import Settings
from app.models import (
    ApplicationStatus,
    JobApplication,
    JobSnapshot,
    ListingState,
    StatusEvent,
)
from app.services import snapshot as snapshot_service
from app.services.snapshot import (
    MAX_BYTES,
    Extracted,
    Fetched,
    SnapshotError,
    assess_ghost,
    extract,
    fetch,
    jd_similarity,
    listing_state,
    same_company,
)

NOW = datetime(2026, 12, 17, 12, tzinfo=UTC)

BODY = """
<h1>Senior Platform Engineer</h1>
<p>Quayside Payments moves money for small businesses. The ledger team owns the services
that record every movement exactly once, at month-end volumes and beyond.</p>
<h2>What you'll do</h2>
<ul>
  <li>Own Python services on Kubernetes that ingest payment events from Kafka.</li>
  <li>Keep PostgreSQL fast under month-end load; design schemas and migrations.</li>
  <li>Improve observability with OpenTelemetry and carry a share of on-call.</li>
</ul>
"""


def day(offset: int) -> str:
    """A date relative to today, so the tests keep passing next year."""
    return (datetime.now(UTC) + timedelta(days=offset)).date().isoformat()


POSTED, VALID = day(-50), day(90)


def page(*, posted: str = POSTED, valid: str | None = VALID, body: str = BODY) -> str:
    ld: dict[str, Any] = {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        "title": "Senior Platform Engineer",
        "datePosted": posted,
        "hiringOrganization": {"@type": "Organization", "name": "Quayside Payments"},
    }
    if valid:
        ld["validThrough"] = valid
    return f"""<!doctype html><html><head><title>Careers | Quayside</title>
<script type="application/ld+json">{json.dumps(ld)}</script>
<script>window.track = 1</script></head>
<body><nav>Home Jobs About</nav><main>{body}</main><footer>© Quayside</footer></body></html>"""


def transport(routes: dict[str, httpx.Response]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        return routes.get(str(request.url), httpx.Response(404, text="not found"))

    return httpx.MockTransport(handler)


def drawn_by_script(description: str, **ld: Any) -> str:
    """A page whose text only exists in the data it embeds for search engines."""
    posting = {"@type": "JobPosting", "description": description, **ld}
    return f"""<html><head><title>Careers | Quayside</title>
<script type="application/ld+json">{json.dumps(posting)}</script></head>
<body><div id="root">Loading the page, please wait a moment.</div></body></html>"""


# --------------------------------------------------------------------------- pure units


def test_extract_reads_text_and_job_posting_dates() -> None:
    ex = extract(page(), "https://jobs.example.com/q/1")
    assert "Kafka" in ex.markdown and "month-end load" in ex.markdown
    assert "window.track" not in ex.markdown and "Home Jobs About" not in ex.markdown
    assert ex.title == "Senior Platform Engineer"
    assert ex.date_posted == datetime.fromisoformat(POSTED).replace(tzinfo=UTC)


@pytest.mark.parametrize(
    ("status", "html", "expected"),
    [
        (200, page(), ListingState.OPEN),
        (410, "", ListingState.CLOSED),
        (
            200,
            page(body="<p>We are no longer accepting applications for this role.</p>"),
            ListingState.CLOSED,
        ),
        (200, page(valid=day(-2)), ListingState.CLOSED),
        (503, "", ListingState.UNKNOWN),
    ],
)
def test_listing_state(status: int, html: str, expected: ListingState) -> None:
    fetched = Fetched("u", "u", status, html)
    ex = extract(html, "u") if html else Extracted(None, "", None, None)
    state, reason = listing_state(fetched, ex, datetime.now(UTC))
    assert state == expected
    assert (reason is None) == (expected == ListingState.OPEN)


def test_similarity_and_company_matching() -> None:
    a = extract(page(), "u").markdown
    reworded = a.replace("Senior Platform Engineer", "Staff Platform Engineer")
    assert jd_similarity(a, reworded) >= 0.8
    assert jd_similarity(a, "Frontend role writing React and CSS all day.") < 0.2
    assert same_company("Quayside Payments, Inc.", "quayside payments")
    assert not same_company("Quayside", "Quayside Labs")


def _app(**kw: Any) -> JobApplication:
    base: dict[str, Any] = {
        "id": 1,
        "company": "Q",
        "role": "R",
        "status": ApplicationStatus.APPLIED,
    }
    return JobApplication(**{**base, **kw})


def test_ghost_levels() -> None:
    assert assess_ghost(_app(jd_first_seen_at=NOW - timedelta(days=5)), None, NOW).level == "none"
    watch = assess_ghost(_app(jd_first_seen_at=NOW - timedelta(days=35)), None, NOW)
    assert watch.level == "watch" and watch.reasons == ["listed for 35 days"]
    assert (
        assess_ghost(_app(jd_first_seen_at=NOW - timedelta(days=70)), None, NOW).level == "likely"
    )
    assert assess_ghost(_app(repost_count=2), None, NOW).level == "likely"
    closed = JobSnapshot(
        job_application_id=1,
        url="u",
        final_url="u",
        http_status=410,
        listing_state=ListingState.CLOSED,
        closed_reason="the listing URL now returns HTTP 410",
    )
    silent = assess_ghost(_app(last_email_at=NOW - timedelta(days=30)), closed, NOW)
    assert silent.level == "watch" and "listing closed" in silent.reasons[0]


# --------------------------------------------------------------------------- API


def test_snapshot_saves_text_dates_and_files(client: TestClient) -> None:
    url = "https://jobs.example.com/quayside/42"
    client.app.state.http_transport = transport({url: httpx.Response(200, html=page())})  # type: ignore[attr-defined]
    aid = client.post(
        "/api/applications",
        json={"company": "Quayside Payments", "role": "Platform", "job_url": url},
    ).json()["id"]

    res = client.post(f"/api/applications/{aid}/snapshot", json={})
    assert res.status_code == 201, res.text
    snap = res.json()
    assert snap["listing_state"] == "open" and snap["has_text"]
    assert snap["date_posted"].startswith(POSTED)

    app = client.get(f"/api/applications/{aid}").json()
    assert "Kafka" in app["archived_jd_markdown"]
    assert app["jd_first_seen_at"].startswith(POSTED)  # datePosted beats "today"
    assert app["listing_state"] == "open"
    assert app["ghost"]["days_listed"] >= 30

    text = client.get(f"/api/applications/{aid}/snapshots/{snap['id']}/text")
    assert "Kafka" in text.text
    raw = client.get(f"/api/applications/{aid}/snapshots/{snap['id']}/html")
    assert raw.headers["content-type"].startswith("text/plain")  # never rendered as HTML
    assert raw.headers["content-security-policy"] == "sandbox"
    assert "<script" in raw.text


def test_closed_listing_is_recorded_and_existing_text_kept(client: TestClient) -> None:
    url = "https://jobs.example.com/gone"
    client.app.state.http_transport = transport({url: httpx.Response(410)})  # type: ignore[attr-defined]
    aid = client.post(
        "/api/applications",
        json={"company": "A", "role": "B", "job_url": url, "archived_jd_markdown": "Original text"},
    ).json()["id"]
    snap = client.post(f"/api/applications/{aid}/snapshot", json={}).json()
    assert snap["listing_state"] == "closed" and not snap["has_text"]
    assert client.get(f"/api/applications/{aid}").json()["archived_jd_markdown"] == "Original text"


def test_reposted_listing_is_counted_and_dated_from_the_first_sighting(client: TestClient) -> None:
    jd = extract(page(), "u").markdown
    first = client.post(
        "/api/applications",
        json={"company": "Quayside Payments", "role": "Platform", "archived_jd_markdown": jd},
    ).json()
    later = client.post(
        "/api/applications",
        json={
            "company": "Quayside Payments Inc.",
            "role": "Platform (re-listed)",
            "archived_jd_markdown": jd.replace("Senior", "Sr."),
        },
    ).json()
    assert later["repost_count"] == 1
    assert later["jd_first_seen_at"] == first["jd_first_seen_at"]
    assert later["ghost"]["level"] in ("watch", "likely")


def test_redated_listing_counts_as_a_repost(client: TestClient) -> None:
    url = "https://jobs.example.com/q/7"
    aid = client.post(
        "/api/applications", json={"company": "Q", "role": "R", "job_url": url}
    ).json()["id"]
    for posted in (day(-80), day(-35)):
        client.app.state.http_transport = transport(
            {url: httpx.Response(200, html=page(posted=posted))}
        )  # type: ignore[attr-defined]
        assert client.post(f"/api/applications/{aid}/snapshot", json={}).status_code == 201
    app = client.get(f"/api/applications/{aid}").json()
    assert app["repost_count"] == 1
    assert app["jd_first_seen_at"].startswith(day(-80))
    assert len(client.get(f"/api/applications/{aid}/snapshots").json()) == 2


def test_snapshot_needs_a_url_and_reports_fetch_failures(client: TestClient) -> None:
    aid = client.post("/api/applications", json={"company": "A", "role": "B"}).json()["id"]
    assert client.post(f"/api/applications/{aid}/snapshot", json={}).status_code == 422

    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("dns failure", request=request)

    client.app.state.http_transport = httpx.MockTransport(boom)  # type: ignore[attr-defined]
    res = client.post(f"/api/applications/{aid}/snapshot", json={"url": "https://nope.example"})
    assert res.status_code == 502 and "Couldn't open nope.example" in res.json()["detail"]
    assert (
        client.post(
            f"/api/applications/{aid}/snapshot", json={"url": "file:///etc/passwd"}
        ).status_code
        == 502
    )


# --------------------------------------------------------------------------- read a listing

LINK = "https://jobs.example.com/q/1"


def _read(client: TestClient, response: httpx.Response | Exception) -> httpx.Response:
    def handler(request: httpx.Request) -> httpx.Response:
        if isinstance(response, Exception):
            raise response
        return response

    client.app.state.http_transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]
    return client.post("/api/applications/read-listing", json={"url": LINK})


def test_a_listing_fills_in_a_new_application_and_saves_nothing(client: TestClient) -> None:
    body = _read(client, httpx.Response(200, html=page())).json()
    assert (body["company"], body["role"]) == ("Quayside Payments", "Senior Platform Engineer")
    assert "- Own Python services on Kubernetes" in body["description"]
    assert client.get("/api/applications").json() == []


@pytest.mark.parametrize(
    "organization",
    [
        {"name": "Marlow &amp; Finch"},
        [{"@type": "Organization", "name": " Marlow & Finch "}],
        "Marlow & Finch",
    ],
)
def test_text_drawn_by_a_script_is_read_from_the_embedded_data(
    client: TestClient, organization: Any
) -> None:
    html = drawn_by_script(
        "&lt;p&gt;" + "We build ledgers in Python. " * 5 + "&lt;/p&gt;",
        title="Python Developer",
        hiringOrganization=organization,
    )
    body = _read(client, httpx.Response(200, html=html)).json()
    assert (body["company"], body["role"]) == ("Marlow & Finch", "Python Developer")
    assert body["description"].startswith("We build ledgers in Python.")
    assert "Loading" not in body["description"]


@pytest.mark.parametrize(
    ("title", "role", "company"),
    [
        ("Job Application for Backend Engineer at Acme", "Backend Engineer", "Acme"),
        ("Backend Engineer @ Acme | Careers", "Backend Engineer", "Acme"),
        ("Careers | Acme", None, None),  # better empty than wrong
    ],
)
def test_page_titles_only_count_when_they_are_clear(
    client: TestClient, title: str, role: str | None, company: str | None
) -> None:
    html = f"<html><head><title>{title}</title></head><body><main>{BODY}</main></body></html>"
    body = _read(client, httpx.Response(200, html=html)).json()
    assert (body["role"], body["company"]) == (role, company)
    assert "Kafka" in body["description"]


@pytest.mark.parametrize(
    ("answer", "says"),
    [
        (httpx.Response(404), "This listing is gone"),
        (httpx.Response(403), "paste it instead"),
        (httpx.Response(200, html="<html><body></body></html>"), "paste it instead"),
        (httpx.ConnectError("no route"), "Check the link"),
    ],
)
def test_pages_that_cannot_be_read_say_what_to_do(
    client: TestClient, answer: httpx.Response | Exception, says: str
) -> None:
    res = _read(client, answer)
    assert res.status_code == 502
    assert res.json()["error"] == "listing_unreadable"
    assert says in res.json()["message"]


# --------------------------------------------------------------------------- where links may lead


def _resolves_to(monkeypatch: pytest.MonkeyPatch, *answers: list[str]) -> list[str]:
    """Each lookup of a name takes the next answer. Returns the addresses connected to."""
    remaining = list(answers)
    connected: list[str] = []

    def getaddrinfo(host: str, port: int, **_: Any) -> list[Any]:
        addresses = remaining.pop(0) if len(remaining) > 1 else remaining[0]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (a, port)) for a in addresses]

    class Backend(httpcore.MockBackend):
        def connect_tcp(self, host: str, *args: Any, **kwargs: Any) -> httpcore.NetworkStream:
            connected.append(host)
            return super().connect_tcp(host, *args, **kwargs)

    reply = [
        b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 5\r\n",
        b"Connection: close\r\n\r\nhello",
    ]
    monkeypatch.setattr(snapshot_service.socket, "getaddrinfo", getaddrinfo)
    monkeypatch.setattr(httpcore, "SyncBackend", lambda: Backend(reply))
    return connected


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.0.0.8",
        "169.254.169.254",
        "224.0.0.1",
        "::1",
        "ff02::1",
        "::ffff:127.0.0.1",
        "64:ff9b::7f00:1",  # NAT64 for 127.0.0.1
        "2002:7f00:1::",  # 6to4 for 127.0.0.1
    ],
)
def test_names_that_lead_to_this_network_are_refused(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    connected = _resolves_to(monkeypatch, [address])
    with pytest.raises(SnapshotError, match="private network"):
        fetch("http://jobs.example.com/1")
    if ":" not in address:
        with pytest.raises(SnapshotError, match="private network"):
            fetch(f"http://{address}/1")
    # One private address among public ones is enough to refuse the name.
    _resolves_to(monkeypatch, ["93.184.216.34", address])
    with pytest.raises(SnapshotError, match="private network"):
        fetch("http://jobs.example.com/1")
    assert connected == []


def test_the_checked_address_is_the_one_connected_to(monkeypatch: pytest.MonkeyPatch) -> None:
    """A name that changes its answer after the check gains nothing: there is one lookup."""
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    connected = _resolves_to(monkeypatch, ["93.184.216.34"], ["127.0.0.1"])
    assert fetch("http://jobs.example.com/1").html == "hello"
    assert connected == ["93.184.216.34"]
    # An address behind NAT64 is public if the IPv4 address in it is.
    connected = _resolves_to(monkeypatch, ["64:ff9b::5db8:d822"])
    assert fetch("http://jobs.example.com/1").status == 200


def test_a_redirect_is_looked_up_again(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        snapshot_service.socket,
        "getaddrinfo",
        lambda host, port, **_: [
            (0, 0, 0, "", ("127.0.0.1" if host == "inside.example" else "93.184.216.34", port))
        ],
    )
    reply = b"HTTP/1.1 302 Found\r\nLocation: http://inside.example/\r\nContent-Length: 0\r\n\r\n"
    monkeypatch.setattr(httpcore, "SyncBackend", lambda: httpcore.MockBackend([reply]))
    with pytest.raises(SnapshotError, match="private network"):
        fetch("http://jobs.example.com/1")


def test_a_page_that_drips_is_given_up_on(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = iter(range(0, 10_000, 5))
    monkeypatch.setattr(snapshot_service.time, "monotonic", lambda: float(next(clock)))
    head = [b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n"]
    monkeypatch.setattr(httpcore, "SyncBackend", lambda: httpcore.MockBackend(head + [b"x"] * 1000))
    monkeypatch.setattr(
        snapshot_service.socket,
        "getaddrinfo",
        lambda host, port, **_: [(0, 0, 0, "", ("93.184.216.34", port))],
    )
    with pytest.raises(SnapshotError, match="took too long"):
        fetch("http://jobs.example.com/1")


def test_limits_and_unknown_character_sets() -> None:
    def answer(**kwargs: Any) -> httpx.MockTransport:
        return httpx.MockTransport(lambda _: httpx.Response(**kwargs))

    url = "https://jobs.example.com/1"
    for charset in ("klingon-8", "base64"):
        headers = {"Content-Type": f"text/html; charset={charset}"}
        page_ = fetch(url, transport=answer(status_code=200, content="é".encode(), headers=headers))
        assert page_.html == "é"
    with pytest.raises(SnapshotError, match="larger than 5 MB"):
        fetch(url, transport=answer(status_code=200, content=b"x" * (MAX_BYTES + 1)))
    with pytest.raises(SnapshotError, match="too many times"):
        fetch(url, transport=answer(status_code=302, headers={"Location": url}))


# --------------------------------------------------------------------------- dates and files


def test_a_borrowed_date_goes_back_when_the_match_ends(client: TestClient) -> None:
    jd = extract(page(), "u").markdown
    url = "https://jobs.example.com/q/9"
    client.app.state.http_transport = transport({url: httpx.Response(200, html=page())})  # type: ignore[attr-defined]
    old = client.post(
        "/api/applications", json={"company": "Quayside", "role": "A", "job_url": url}
    ).json()["id"]
    client.post(f"/api/applications/{old}/snapshot", json={})

    def add() -> int:
        body = {"company": "Quayside", "role": "B", "archived_jd_markdown": jd}
        row = client.post("/api/applications", json=body).json()
        assert row["jd_first_seen_at"].startswith(POSTED) and row["repost_count"] == 1
        return int(row["id"])

    def read(id_: int) -> Any:
        return client.get(f"/api/applications/{id_}").json()

    today = day(0)
    first, second = add(), None
    # Its own text changes to another job: it is no repost, and nobody lent it a date.
    other = {"archived_jd_markdown": "Frontend role writing React and CSS all day, every day."}
    client.patch(f"/api/applications/{first}", json=other)
    assert read(first)["jd_first_seen_at"].startswith(today)
    assert read(old)["repost_count"] == 0 and read(old)["jd_first_seen_at"].startswith(POSTED)
    # The one that lent the date is deleted.
    second = add()
    assert client.delete(f"/api/applications/{old}").status_code == 204
    assert read(second)["jd_first_seen_at"].startswith(today)
    # Without a description there is no listing to date.
    client.patch(f"/api/applications/{second}", json={"archived_jd_markdown": None})
    assert read(second)["jd_first_seen_at"] is None


def test_applied_earlier_is_recorded_on_that_day(client: TestClient) -> None:
    aid = client.post("/api/applications", json={"company": "A", "role": "B"}).json()["id"]
    applied = datetime.now(UTC) - timedelta(days=9)
    client.patch(
        f"/api/applications/{aid}",
        json={"status": "Interview", "applied_at": applied.isoformat()},
    )
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        steps = session.exec(select(StatusEvent).order_by(StatusEvent.id)).all()  # type: ignore[arg-type]
    assert [s.to_status for s in steps] == ["Saved", "Applied", "Interview"]
    assert steps[1].changed_at == applied and steps[2].changed_at > applied


def test_two_snapshots_in_one_second_keep_their_files_and_a_failed_one_leaves_none(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = "https://jobs.example.com/q/3"
    client.app.state.http_transport = transport({url: httpx.Response(200, html=page())})  # type: ignore[attr-defined]
    aid = client.post(
        "/api/applications", json={"company": "Q", "role": "R", "job_url": url}
    ).json()["id"]
    now = datetime.now(UTC)
    monkeypatch.setattr(snapshot_service, "utcnow", lambda: now)
    for _ in range(2):
        assert client.post(f"/api/applications/{aid}/snapshot", json={}).status_code == 201
    folder = client.app.state.settings.snapshot_dir / f"application-{aid}"  # type: ignore[attr-defined]
    assert len(list(folder.iterdir())) == 4

    def deleted_meanwhile(*_: Any, **__: Any) -> None:
        raise IntegrityError("x", {}, Exception())

    monkeypatch.setattr(applications_api, "refresh_listing_signals", deleted_meanwhile)
    assert client.post(f"/api/applications/{aid}/snapshot", json={}).status_code == 404
    assert len(list(folder.iterdir())) == 4


def test_the_page_title_is_not_the_job_title(client: TestClient) -> None:
    html = drawn_by_script("We build ledgers in Python. " * 5, hiringOrganization="Acme")
    body = _read(client, httpx.Response(200, html=html)).json()
    assert (body["role"], body["company"]) == (None, "Acme")
    html = drawn_by_script("We build ledgers. " * 5, title="R&amp;D Engineer")
    assert _read(client, httpx.Response(200, html=html)).json()["role"] == "R&D Engineer"


def test_saved_files_are_found_after_the_data_folder_moved(
    client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    url = "https://jobs.example.com/q/4"
    client.app.state.http_transport = transport({url: httpx.Response(200, html=page())})  # type: ignore[attr-defined]
    aid = client.post(
        "/api/applications", json={"company": "Q", "role": "R", "job_url": url}
    ).json()["id"]
    sid = client.post(f"/api/applications/{aid}/snapshot", json={}).json()["id"]
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        stored = session.get(JobSnapshot, sid).markdown_path  # type: ignore[union-attr]
    assert stored and stored.startswith("snapshots/")
    text = settings.locate(stored).read_text()
    # A row written before paths were relative, from a home folder that has another name now.
    legacy = f"/Users/old-name/.stint/{stored}"
    assert settings.locate(legacy).read_text() == text
    assert settings.locate("/nowhere/at/all.pdf") == Path("/nowhere/at/all.pdf")
    outside = tmp_path / "elsewhere.pdf"
    assert settings.portable(outside) == str(outside)
