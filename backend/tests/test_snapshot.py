from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.models import ApplicationStatus, JobApplication, JobSnapshot, ListingState
from app.services.snapshot import (
    Extracted,
    Fetched,
    assess_ghost,
    extract,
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


def page(*, posted: str = "2026-11-01", valid: str | None = "2027-03-01", body: str = BODY) -> str:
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
    assert ex.date_posted == datetime(2026, 11, 1, tzinfo=UTC)


@pytest.mark.parametrize(
    ("status", "html", "valid", "expected"),
    [
        (200, page(), "2027-03-01", ListingState.OPEN),
        (410, "", None, ListingState.CLOSED),
        (
            200,
            page(body="<p>We are no longer accepting applications for this role.</p>"),
            None,
            ListingState.CLOSED,
        ),
        (200, page(valid="2026-12-01"), "2026-12-01", ListingState.CLOSED),
        (503, "", None, ListingState.UNKNOWN),
    ],
)
def test_listing_state(status: int, html: str, valid: str | None, expected: ListingState) -> None:
    fetched = Fetched("u", "u", status, html)
    ex = extract(html, "u") if html else Extracted(None, "", None, None)
    state, reason = listing_state(fetched, ex, NOW)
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
    assert snap["date_posted"].startswith("2026-11-01")

    app = client.get(f"/api/applications/{aid}").json()
    assert "Kafka" in app["archived_jd_markdown"]
    assert app["jd_first_seen_at"].startswith("2026-11-01")  # datePosted beats "today"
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
    for posted in ("2026-10-01", "2026-11-15"):
        client.app.state.http_transport = transport(
            {url: httpx.Response(200, html=page(posted=posted))}
        )  # type: ignore[attr-defined]
        assert client.post(f"/api/applications/{aid}/snapshot", json={}).status_code == 201
    app = client.get(f"/api/applications/{aid}").json()
    assert app["repost_count"] == 1
    assert app["jd_first_seen_at"].startswith("2026-10-01")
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
