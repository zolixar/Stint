from __future__ import annotations

import base64
import json
import time
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient
from keyring.errors import KeyringLocked, PasswordDeleteError
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, select

from app.config import Settings
from app.models import ApplicationStatus as S
from app.models import EmailEvent, EmailProvider, JobApplication, StatusEvent
from app.services.email import sync as sync_service
from app.services.email import tokens
from app.services.email.classify import MailMessage, classify
from app.services.email.match import match_application
from app.services.email.providers import (
    MailError,
    PendingAuth,
    PendingAuths,
    mailbox,
    since_last_sync,
)
from app.services.email.sync import apply_messages, next_status
from app.services.email.tokens import KeyringTokenStore, MemoryTokenStore, TokenStoreError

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
    assert again["already_seen"] == 4 and again["changes"] == []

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


# --------------------------------------------------------------------------- wording


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Unfortunately, we need to reschedule your interview.", S.INTERVIEW),
        ("Unfortunately, that slot is no longer available. Pick another interview time.", None),
        ("Unfortunately, we won't be moving forward with your application.", S.REJECTED),
        ("Unfortunately, the position has now been filled.", S.REJECTED),
        ("Unfortunately, after careful\nreview, you were not selected.", S.REJECTED),
        ("Unfortunately, we are unable to offer you the role.", S.REJECTED),
        ("Unfortunately, your application was unsuccessful.", S.REJECTED),
        ("Unfortunately, we've decided to go in a different direction.", S.REJECTED),
        ("Finish your application to Quayside before Friday.", None),
        ("Your application to Quayside was sent.", S.APPLIED),
    ],
)
def test_unfortunately_is_not_a_decision(text: str, expected: S | None) -> None:
    verdict = classify(mail("jobs@quayside.com", "An update", text))
    assert (verdict.status if verdict else None) == expected


@pytest.mark.parametrize(
    ("company", "sender", "matches"),
    [
        ("Meta", "x@metabase.com", False),
        ("Meta", "x@metacareers.com", True),
        ("Acme", "x@acme-hq.com", True),
        ("The Company", "x@company.com", False),
        ("Meta", "meta", False),  # no address at all
    ],
)
def test_domains_belong_to_one_company(company: str, sender: str, matches: bool) -> None:
    app = JobApplication(id=1, company=company, role="R", updated_at=T0)
    assert (match_application(mail(sender, "Hello"), [app]) is not None) == matches


# --------------------------------------------------------------------------- applying a batch


def _events(client: TestClient, model: Any = EmailEvent) -> list[Any]:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        return list(session.exec(select(model)).all())


def _add(client: TestClient, company: str, **fields: Any) -> int:
    body = {"company": company, "role": "R", **fields}
    return int(client.post("/api/applications", json=body).json()["id"])


def test_deleting_an_application_during_a_sync_waits_for_it(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept, gone = _add(client, "Quayside"), _add(client, "Corvid")
    batch = [
        mail("jobs@quayside.com", "Thank you for applying", mid="a", at=T0),
        mail("jobs@corvid.com", "Thank you for applying", mid="b", at=T0 + timedelta(hours=1)),
        mail("jobs@quayside.com", "Schedule an interview", mid="c", at=T0 + timedelta(hours=2)),
    ]
    real = sync_service.match_application
    deletion: list[Future[httpx.Response]] = []

    with ThreadPoolExecutor(1) as pool:

        def match(msg: MailMessage, applications: Any) -> Any:
            if msg.provider_message_id == "b":
                deletion.append(pool.submit(client.delete, f"/api/applications/{gone}"))
                time.sleep(0.2)
                assert not deletion[0].done()
            return real(msg, applications)

        monkeypatch.setattr(sync_service, "match_application", match)
        with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
            report = apply_messages(session, EmailProvider.GMAIL, batch)
    assert deletion[0].result().status_code == 204
    assert report.error is None and (report.relevant, report.unmatched) == (3, 0)
    assert [c.to_status for c in report.changes] == ["Applied", "Applied", "Interview"]
    assert client.get(f"/api/applications/{kept}").json()["status"] == "Interview"
    assert {e.provider_message_id: e.job_application_id for e in _events(client)} == {
        "a": kept,
        "b": None,
        "c": kept,
    }


def test_a_message_recorded_twice_counts_once(client: TestClient) -> None:
    _add(client, "Quayside")
    batch = [mail("jobs@quayside.com", "Thank you for applying")]
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        apply_messages(session, EmailProvider.GMAIL, batch)
        # As if another copy of Stint had saved it after this one looked.
        again = apply_messages(session, EmailProvider.GMAIL, batch, seen=set())
    assert (again.relevant, again.already_seen, again.changes) == (0, 1, [])
    assert len(_events(client)) == 1


def _connected(client: TestClient, store: MemoryTokenStore, **record: Any) -> None:
    saved = {"refresh_token": "r", "access_token": "a", "expires_at": 9e12, "account": "j@x"}
    store.save("gmail", {**saved, "last_sync_at": None, **record})
    client.app.state.http_transport = google([])  # type: ignore[attr-defined]


def test_a_failed_save_is_reported_and_tried_again(
    gmail_client: TestClient, token_store: MemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    _connected(gmail_client, token_store)
    _add(gmail_client, "Quayside")

    def full(_: Session) -> None:
        raise OperationalError("COMMIT", {}, Exception("disk full"))

    with monkeypatch.context() as broken:
        broken.setattr(Session, "commit", full)
        [report] = gmail_client.post("/api/email/sync", json={}).json()
    assert "couldn't be saved" in report["error"] and report["changes"] == []
    assert token_store.data["gmail"]["last_sync_at"] is None
    [report] = gmail_client.post("/api/email/sync", json={}).json()
    assert report["error"] is None and len(report["changes"]) == 2


def test_moving_an_email_takes_back_what_it_did(client: TestClient) -> None:
    wrong = _add(
        client, "Quayside", status="Applied", applied_at=(T0 - timedelta(days=9)).isoformat()
    )
    right = _add(
        client, "Corvid", status="Applied", applied_at=(T0 - timedelta(days=9)).isoformat()
    )
    earlier = mail(
        "jobs@quayside.com", "Thank you for applying", mid="a", at=T0 - timedelta(days=5)
    )
    rejection = mail("jobs@quayside.com", "Update", "You were not selected.", mid="b")
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        apply_messages(session, EmailProvider.GMAIL, [earlier, rejection])
    assert client.get(f"/api/applications/{wrong}").json()["status"] == "Rejected"
    event = next(e for e in _events(client) if e.provider_message_id == "b")
    res = client.patch(f"/api/email/events/{event.id}", json={"job_application_id": right})
    assert res.status_code == 200
    before, after = (client.get(f"/api/applications/{i}").json() for i in (wrong, right))
    assert (before["status"], after["status"]) == ("Applied", "Rejected")
    assert datetime.fromisoformat(before["last_email_at"]) == earlier.received_at
    steps = [(e.job_application_id, e.to_status) for e in _events(client, StatusEvent)]
    assert (wrong, "Rejected") not in steps and (right, "Rejected") in steps


# --------------------------------------------------------------------------- incremental sync


def test_the_background_sync_starts_where_the_last_one_ended() -> None:
    now = datetime.now(UTC)
    ago = since_last_sync({"last_sync_at": (now - timedelta(days=20)).isoformat()})
    assert timedelta(days=20) < now - ago < timedelta(days=22)
    assert timedelta(days=29) < now - since_last_sync({"last_sync_at": None}) < timedelta(days=31)
    ahead = since_last_sync({"last_sync_at": (now + timedelta(days=9)).isoformat()})
    assert ahead < now


def test_personal_mail_is_downloaded_once(
    gmail_client: TestClient, token_store: MemoryTokenStore, settings: Settings
) -> None:
    _connected(gmail_client, token_store)
    gmail_client.post("/api/email/sync", json={})
    remembered = settings.data_dir / "cache" / "mail" / "gmail.json"
    assert json.loads(remembered.read_text())["ids"] == ["g3"]
    calls: list[httpx.Request] = []
    gmail_client.app.state.http_transport = google(calls)  # type: ignore[attr-defined]
    gmail_client.post("/api/email/sync", json={})
    assert [r.url.path.rsplit("/", 1)[-1] for r in calls] == ["messages"]
    gmail_client.post("/api/email/gmail/disconnect")
    assert not remembered.exists()


# --------------------------------------------------------------------------- the keychain


def test_a_locked_keychain_is_not_a_disconnected_account(
    gmail_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def locked(*_: Any) -> None:
        raise KeyringLocked("locked")

    gmail_client.app.state.token_store = KeyringTokenStore()  # type: ignore[attr-defined]
    monkeypatch.setattr(tokens.keyring, "get_password", locked)
    monkeypatch.setattr(tokens.keyring, "delete_password", locked)
    accounts = gmail_client.get("/api/email/accounts").json()
    assert all(not a["connected"] and "keychain" in a["error"] for a in accounts)
    reports = gmail_client.post("/api/email/sync", json={}).json()
    assert all("keychain" in r["error"] for r in reports)
    assert gmail_client.post("/api/email/gmail/disconnect").status_code == 503

    def nothing(*_: Any) -> None:
        raise PasswordDeleteError("not found")

    monkeypatch.setattr(tokens.keyring, "delete_password", nothing)
    monkeypatch.setattr(tokens.keyring, "get_password", lambda *_: None)
    assert gmail_client.post("/api/email/gmail/disconnect").status_code == 204
    monkeypatch.setattr(tokens.keyring, "get_password", lambda *_: '{"refresh_token": "r"}')
    assert gmail_client.post("/api/email/gmail/disconnect").status_code == 503


def _outlook(store: MemoryTokenStore, settings: Settings, handler: Any) -> Any:
    settings.outlook_client_id = "cid"
    store.save(
        "outlook", {"refresh_token": "old", "access_token": "a", "expires_at": 0, "account": "j@x"}
    )
    return mailbox("outlook", settings, store, httpx.MockTransport(handler))


def test_a_new_refresh_token_is_saved_or_not_asked_for(
    settings: Settings, token_store: MemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        if request.url.path.endswith("/token"):
            return httpx.Response(200, json={"access_token": "b", "refresh_token": "new"})
        assert request.headers["authorization"] == "Bearer b"
        return httpx.Response(200, json={"value": []})

    box = _outlook(token_store, settings, handler)
    assert list(box.messages(T0)) == []
    assert token_store.data["outlook"]["refresh_token"] == "new"

    def locked(_: str) -> None:
        raise TokenStoreError("The keychain is locked.")

    box = _outlook(token_store, settings, handler)
    asked.clear()
    monkeypatch.setattr(token_store, "load", locked)
    with pytest.raises(MailError, match="locked"):
        list(box.messages(T0))
    assert asked == []  # Microsoft would have replaced a token that couldn't be kept


# --------------------------------------------------------------------------- odd answers


def test_outlook_pages_are_followed_only_at_microsoft(
    settings: Settings, token_store: MemoryTokenStore
) -> None:
    def message(mid: str) -> dict[str, Any]:
        return {"id": mid, "subject": mid, "receivedDateTime": "2026-12-02T10:00:00Z"}

    pages = {
        None: {
            "value": [message("1"), {"subject": "no id"}],
            "@odata.nextLink": "https://graph.microsoft.com/v1.0/next?page=2",
        },
        "2": {"value": [message("2")], "@odata.nextLink": "https://evil.example/next"},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/token"):
            return httpx.Response(200, json={"access_token": "b", "refresh_token": "new"})
        assert request.url.host == "graph.microsoft.com"
        return httpx.Response(200, json=pages[request.url.params.get("page")])

    read = []
    with pytest.raises(MailError, match="next page"):
        for m in _outlook(token_store, settings, handler).messages(T0):
            read.append(m.provider_message_id)
    assert read == ["1", "2"]


def test_a_message_deleted_meanwhile_is_left_out(
    gmail_client: TestClient, token_store: MemoryTokenStore
) -> None:
    _connected(gmail_client, token_store)
    usual = google([])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/g1"):
            return httpx.Response(404)
        if request.url.path.endswith("/g2"):
            return httpx.Response(200, json={"id": "g2"})
        return usual.handle_request(request)

    gmail_client.app.state.http_transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]
    [report] = gmail_client.post("/api/email/sync", json={}).json()
    assert report["error"] is None and (report["scanned"], report["relevant"]) == (2, 1)


def test_started_sign_ins_are_limited_and_used_once() -> None:
    pending = PendingAuths()
    states = [pending.add(PendingAuth("gmail", "v", "u")) for _ in range(40)]
    assert pending.take(states[0]) is None  # the oldest made room
    assert pending.take(states[-1]) is not None
    assert pending.take(states[-1]) is None
