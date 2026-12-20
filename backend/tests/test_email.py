from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient

from app.models import ApplicationStatus as S
from app.models import JobApplication
from app.services.email.classify import MailMessage, classify
from app.services.email.match import match_application
from app.services.email.sync import next_status
from app.services.email.tokens import MemoryTokenStore

T0 = datetime(2026, 12, 1, 9, tzinfo=UTC)


def mail(
    sender: str, subject: str, body: str = "", mid: str = "m1", at: datetime = T0
) -> MailMessage:
    return MailMessage(mid, sender, subject, body, at)


# --------------------------------------------------------------------------- classifier


@pytest.mark.parametrize(
    ("subject", "body", "expected"),
    [
        (
            "Thank you for applying to Quayside",
            "We have received your application for Senior Platform Engineer.",
            S.APPLIED,
        ),
        (
            "Your application to Quayside Payments",
            "Thanks for your interest. Unfortunately, we have decided to move forward with other candidates.",
            S.REJECTED,
        ),
        (
            "Next steps: Quayside coding challenge",
            "Please complete the HackerRank assessment within 5 days.",
            S.OA,
        ),
        (
            "Interview with Quayside Payments",
            "We'd like to schedule a technical interview. Please share your availability.",
            S.INTERVIEW,
        ),
        ("Quayside offer", "We are pleased to extend you an offer for the role.", S.OFFER),
        (
            "Rescheduled",
            "Unfortunately the interviewer is ill, so we need to reschedule your interview for Thursday.",
            S.INTERVIEW,
        ),
        ("Quayside newsletter", "Read about our new office!", None),
    ],
)
def test_classifier(subject: str, body: str, expected: S | None) -> None:
    verdict = classify(mail("Recruiting <jobs@quayside.com>", subject, body))
    assert (verdict.status if verdict else None) == expected
    if verdict:
        assert verdict.evidence  # always says which phrase decided it


def test_assessment_vendor_domain_alone_counts() -> None:
    verdict = classify(
        mail("noreply@codesignal.com", "Quayside Payments has invited you", "Click to begin.")
    )
    assert verdict is not None and verdict.status == S.OA


# --------------------------------------------------------------------------- matcher


def _apps() -> list[JobApplication]:
    now = T0
    return [
        JobApplication(
            id=1,
            company="Quayside Payments",
            role="Senior Platform Engineer",
            status=S.APPLIED,
            updated_at=now,
        ),
        JobApplication(
            id=2,
            company="Quayside Payments",
            role="Data Engineer",
            status=S.APPLIED,
            updated_at=now - timedelta(days=1),
        ),
        JobApplication(
            id=3,
            company="Corvid Labs",
            role="Software Engineer II",
            status=S.APPLIED,
            updated_at=now,
        ),
    ]


def test_matches_company_domain_and_prefers_the_named_role() -> None:
    m = match_application(
        mail("talent@quaysidepayments.com", "Your Data Engineer application"), _apps()
    )
    assert m is not None and m.application.id == 2 and "quaysidepayments.com" in m.reason


def test_matches_ats_mail_by_company_name() -> None:
    m = match_application(
        mail("Corvid Labs Hiring Team <no-reply@us.greenhouse-mail.io>", "Thank you for applying"),
        _apps(),
    )
    assert m is not None and m.application.id == 3


def test_no_match_for_unrelated_senders() -> None:
    assert (
        match_application(mail("news@substack.com", "Corvid Labs raises funding"), _apps()) is None
    )
    # An ATS email that names no tracked company stays unmatched.
    assert (
        match_application(mail("no-reply@lever.co", "Thanks for applying to Acme"), _apps()) is None
    )


def test_status_only_moves_forward_except_rejection() -> None:
    assert next_status(S.INTERVIEW, S.APPLIED) is None
    assert next_status(S.APPLIED, S.INTERVIEW) == S.INTERVIEW
    assert next_status(S.OFFER, S.REJECTED) == S.REJECTED
    assert next_status(S.REJECTED, S.INTERVIEW) is None
    assert next_status(S.GHOSTED, S.APPLIED) == S.APPLIED


# --------------------------------------------------------------------------- Gmail, end to end

GMAIL_MESSAGES = {
    "g1": (
        "Quayside Recruiting <jobs@quayside.com>",
        "Thank you for applying",
        "We have received your application.",
        T0,
    ),
    "g2": (
        "Quayside Recruiting <jobs@quayside.com>",
        "Interview invitation",
        "We'd like to schedule a phone screen this week.",
        T0 + timedelta(days=4),
    ),
    "g3": ("Mom <mom@example.com>", "Dinner Sunday?", "Bring dessert.", T0 + timedelta(days=5)),
    "g4": (
        "Acme Talent <no-reply@ashbyhq.com>",
        "Acme: thanks for applying",
        "We have received your application.",
        T0 + timedelta(days=6),
    ),
}


def _b64(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode()).decode().rstrip("=")


def google(calls: list[httpx.Request]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        url = str(request.url)
        if url.startswith("https://oauth2.googleapis.com/token"):
            form = parse_qs(request.content.decode())
            if form["grant_type"] == ["authorization_code"]:
                assert form["code_verifier"][0] and form["code"] == ["the-code"]
                return httpx.Response(
                    200, json={"access_token": "at", "refresh_token": "rt", "expires_in": 3600}
                )
            return httpx.Response(200, json={"access_token": "at2", "expires_in": 3600})
        assert request.headers["authorization"].startswith("Bearer ")
        if url.endswith("/users/me/profile"):
            return httpx.Response(200, json={"emailAddress": "jordan@example.com"})
        if "/users/me/messages?" in url:
            return httpx.Response(200, json={"messages": [{"id": k} for k in GMAIL_MESSAGES]})
        mid = request.url.path.rsplit("/", 1)[-1]
        sender, subject, body, at = GMAIL_MESSAGES[mid]
        return httpx.Response(
            200,
            json={
                "id": mid,
                "internalDate": str(int(at.timestamp() * 1000)),
                "payload": {
                    "mimeType": "multipart/alternative",
                    "headers": [
                        {"name": "From", "value": sender},
                        {"name": "Subject", "value": subject},
                    ],
                    "parts": [
                        {"mimeType": "text/html", "body": {"data": _b64(f"<p>{body}</p>")}},
                        {"mimeType": "text/plain", "body": {"data": _b64(body)}},
                    ],
                },
            },
        )

    return httpx.MockTransport(handler)


@pytest.fixture
def gmail_client(client: TestClient) -> TestClient:
    s = client.app.state.settings  # type: ignore[attr-defined]
    s.gmail_client_id = "cid.apps.googleusercontent.com"
    from pydantic import SecretStr

    s.gmail_client_secret = SecretStr("not-really-secret")
    return client


def test_gmail_not_configured_explains_setup(client: TestClient) -> None:
    res = client.post("/api/email/gmail/connect")
    assert res.status_code == 424 and "Google Cloud Console" in res.json()["detail"]
    accounts = {a["provider"]: a for a in client.get("/api/email/accounts").json()}
    assert accounts["gmail"]["configured"] is False and accounts["outlook"]["connected"] is False


def test_gmail_connect_sync_and_assign(
    gmail_client: TestClient, token_store: MemoryTokenStore
) -> None:
    c = gmail_client
    calls: list[httpx.Request] = []
    c.app.state.http_transport = google(calls)  # type: ignore[attr-defined]
    quayside = c.post(
        "/api/applications", json={"company": "Quayside", "role": "Platform Engineer"}
    ).json()

    url = c.post("/api/email/gmail/connect").json()["authorize_url"]
    q = parse_qs(urlparse(url).query)
    assert q["scope"] == ["https://www.googleapis.com/auth/gmail.readonly"]
    assert q["code_challenge_method"] == ["S256"] and q["code_challenge"][0]
    assert q["redirect_uri"][0].startswith("http://127.0.0.1:")

    page = c.get("/api/email/oauth/callback", params={"state": q["state"][0], "code": "the-code"})
    assert "Connected" in page.text and "jordan@example.com" in page.text
    assert token_store.load("gmail")["refresh_token"] == "rt"  # type: ignore[index]
    # A replayed callback is refused: the state is single-use.
    assert (
        "expired"
        in c.get("/api/email/oauth/callback", params={"state": q["state"][0], "code": "x"}).text
    )

    reports = c.post("/api/email/sync", json={"days": 30}).json()
    gmail = next(r for r in reports if r["provider"] == "gmail")
    assert gmail["error"] is None and gmail["scanned"] == 4 and gmail["relevant"] == 3
    assert [(ch["from_status"], ch["to_status"]) for ch in gmail["changes"]] == [
        ("Saved", "Applied"),
        ("Applied", "Interview"),
    ]
    assert gmail["unmatched"] == 1  # the Acme email names no tracked application

    app = c.get(f"/api/applications/{quayside['id']}").json()
    assert app["status"] == "Interview"
    assert app["applied_at"].startswith("2026-12-01")
    emails = c.get(f"/api/applications/{quayside['id']}/emails").json()
    assert {e["subject"] for e in emails} == {"Thank you for applying", "Interview invitation"}
    assert all(e["classification_reason"] and e["match_reason"] for e in emails)
    # Personal mail is read but never stored.
    assert all("Dinner" not in e["subject"] for e in c.get("/api/email/events").json())

    # Syncing again records nothing twice.
    again = next(r for r in c.post("/api/email/sync", json={}).json() if r["provider"] == "gmail")
    assert again["already_seen"] == 3 and again["changes"] == []

    # The unmatched Acme email can be assigned by hand, which applies what it says.
    acme = c.post("/api/applications", json={"company": "Acme", "role": "Backend"}).json()
    unmatched = c.get("/api/email/events", params={"unmatched": True}).json()
    assigned = c.patch(
        f"/api/email/events/{unmatched[0]['id']}", json={"job_application_id": acme["id"]}
    ).json()
    assert assigned["match_reason"] == "assigned by you"
    assert c.get(f"/api/applications/{acme['id']}").json()["status"] == "Applied"

    assert all(
        r.method == "GET" for r in calls if "gmail.googleapis.com" in str(r.url)
    )  # read-only
    c.post("/api/email/gmail/disconnect")
    assert token_store.load("gmail") is None


def test_outlook_messages_are_read_from_graph(
    client: TestClient, token_store: MemoryTokenStore
) -> None:
    from app.services.email.providers import mailbox

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["prefer"] == 'outlook.body-content-type="text"'
        assert "receivedDateTime ge" in request.url.params["$filter"]
        return httpx.Response(
            200,
            json={
                "value": [
                    {
                        "id": "o1",
                        "subject": "Interview with Corvid Labs",
                        "from": {
                            "emailAddress": {"name": "Corvid", "address": "people@corvidlabs.com"}
                        },
                        "receivedDateTime": "2026-12-02T10:00:00Z",
                        "body": {
                            "contentType": "text",
                            "content": "Can we schedule an interview for Tuesday?",
                        },
                    }
                ]
            },
        )

    token_store.save(
        "outlook", {"refresh_token": "r", "access_token": "a", "expires_at": 9e12, "account": "j@x"}
    )
    box = mailbox("outlook", client.app.state.settings, token_store, httpx.MockTransport(handler))  # type: ignore[attr-defined]
    [msg] = list(box.messages(T0))
    assert msg.address == "people@corvidlabs.com" and msg.received_at.day == 2
    verdict = classify(msg)
    assert verdict is not None and verdict.status == S.INTERVIEW
