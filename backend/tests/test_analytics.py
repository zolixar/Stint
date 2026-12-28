from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session, select

from app.config import Settings
from app.db import alembic_config, make_engine, run_migrations
from app.demo import demo_tailoring
from app.models import (
    ApplicationStatus,
    EmailEvent,
    EmailProvider,
    JobApplication,
    JobSnapshot,
    StatusEvent,
    StatusSource,
)
from app.services.analytics import build_analytics, trace
from app.services.email.classify import MailMessage
from app.services.email.sync import apply_messages

S = ApplicationStatus
NOW = datetime(2026, 6, 17, 12, tzinfo=UTC)  # a Wednesday


def ago(days: int) -> datetime:
    return NOW - timedelta(days=days)


def app_(id: int, status: S, applied: int | None = 10) -> JobApplication:
    return JobApplication(
        id=id,
        company=f"C{id}",
        role="Engineer",
        status=status,
        applied_at=None if applied is None else ago(applied),
    )


def ev(app_id: int, to: S, days: int, source: str = "manual", frm: S | None = None) -> StatusEvent:
    return StatusEvent(
        job_application_id=app_id,
        from_status=frm,
        to_status=to,
        source=StatusSource(source),
        changed_at=ago(days),
    )


def test_rejection_keeps_the_stage_it_came_after() -> None:
    journey = trace(app_(1, S.REJECTED), [ev(1, S.INTERVIEW, 5), ev(1, S.REJECTED, 2)])
    assert (journey.furthest, journey.replied) == (S.INTERVIEW, True)
    assert journey.first_reply_at == ago(5)

    straight = trace(app_(1, S.REJECTED), [ev(1, S.REJECTED, 2)])
    assert (straight.furthest, straight.replied) == (S.APPLIED, True)


def test_the_stage_moved_from_counts_even_without_earlier_history() -> None:
    journey = trace(app_(1, S.REJECTED), [ev(1, S.REJECTED, 2, frm=S.INTERVIEW)])
    assert journey.furthest == S.INTERVIEW


def test_moving_back_by_hand_is_a_correction() -> None:
    misclick = [ev(1, S.OFFER, 3, frm=S.APPLIED), ev(1, S.APPLIED, 2, frm=S.OFFER)]
    journey = trace(app_(1, S.APPLIED), misclick)
    assert (journey.furthest, journey.replied, journey.first_reply_at) == (S.APPLIED, False, None)

    wrong_email = [ev(1, S.REJECTED, 3, "email"), ev(1, S.APPLIED, 2, frm=S.REJECTED)]
    assert not trace(app_(1, S.APPLIED), wrong_email).replied


def test_an_older_email_never_lowers_the_stage() -> None:
    events = [ev(1, S.INTERVIEW, 5), ev(1, S.OA, 3, "email")]
    assert trace(app_(1, S.INTERVIEW), events).furthest == S.INTERVIEW


def test_counts_waits_and_weeks() -> None:
    applications = [
        app_(1, S.SAVED, None),  # never sent
        app_(2, S.APPLIED, 2),  # waiting
        app_(3, S.APPLIED, 30),  # silent for the whole window
        app_(4, S.GHOSTED, 9),  # you gave up early
        app_(5, S.OFFER, 16),
        app_(6, S.REJECTED, 16),
    ]
    events = [ev(5, S.INTERVIEW, 12), ev(5, S.OFFER, 4), ev(6, S.REJECTED, 10)]
    a = build_analytics(applications, events, [], {}, NOW)
    assert vars(a.funnel) == {
        "sent": 5,
        "replied": 2,
        "advanced": 1,
        "interviewed": 1,
        "offers": 1,
    }
    assert (a.waiting, a.no_reply) == (1, 2)
    assert (a.median_days_to_reply, a.reply_times_known) == (5.0, 2)  # 4 and 6 days

    assert a.weeks[0].starts_on == date(2026, 5, 18) and a.weeks[-1].starts_on == date(2026, 6, 15)
    assert [(w.sent, w.replied) for w in a.weeks] == [(1, 0), (0, 0), (2, 2), (1, 0), (1, 0)]

    recent = build_analytics(applications, events, [], {}, NOW, days=14)
    assert [r.application_id for r in recent.applications] == [2, 4]


def test_applied_date_after_the_reply_is_not_a_wait() -> None:
    a = build_analytics([app_(1, S.OA, 1)], [ev(1, S.OA, 5)], [], {}, NOW)
    assert a.funnel.replied == 1
    assert a.median_days_to_reply is None and a.reply_times_known == 0


def test_empty_database(client: TestClient) -> None:
    body = client.get("/api/analytics").json()
    assert body["funnel"]["sent"] == 0
    assert body["weeks"] == [] and body["by_resume"] == [] and body["applications"] == []
    assert client.get("/api/analytics", params={"days": 0}).status_code == 422


def test_api_records_history_and_groups_by_resume(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    mid = client.post(
        "/api/master-resumes", json={"name": "M", "structured_json": seed_json}
    ).json()["id"]

    def add(company: str, **version: Any) -> int:
        body = {"company": company, "role": "Eng", "status": "Applied"}
        aid: int = client.post("/api/applications", json=body).json()["id"]
        if version:
            version.pop("link")
            payload = {"master_id": mid, "job_application_id": aid, **version}
            assert client.post("/api/resumes/versions", json=payload).status_code == 201
        return aid

    tailored = add("Tailored", link=True, tailored_json=demo_tailoring(seed_json))
    add("As is", link=True)
    add("No resume")
    for status in ("Interview", "Rejected"):
        client.patch(f"/api/applications/{tailored}", json={"status": status})

    body = client.get("/api/analytics").json()
    groups = {g["kind"]: g for g in body["by_resume"]}
    assert list(groups) == ["tailored", "as_is", "none"]
    assert groups["tailored"]["master_name"] == "M"
    assert groups["tailored"]["funnel"]["interviewed"] == 1
    assert groups["as_is"]["funnel"] == {
        "sent": 1,
        "replied": 0,
        "advanced": 0,
        "interviewed": 0,
        "offers": 0,
    }
    assert groups["none"]["master_name"] is None


def test_interview_email_after_the_rejection_is_still_counted(client: TestClient) -> None:
    aid = client.post(
        "/api/applications",
        json={"company": "Quayside Payments", "role": "Eng", "status": "Rejected"},
    ).json()["id"]
    message = MailMessage(
        provider_message_id="m1",
        sender="Dana <dana@quaysidepayments.com>",
        subject="Interview invitation: Engineer",
        body="We'd like to invite you to an interview.",
        received_at=datetime.now(UTC) - timedelta(days=3),
    )
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        report = apply_messages(session, EmailProvider.GMAIL, [message])
    assert report.relevant == 1 and report.changes == []  # the rejection stands
    assert client.get(f"/api/applications/{aid}").json()["status"] == "Rejected"
    assert client.get("/api/analytics").json()["funnel"]["interviewed"] == 1


def test_deleting_an_application_unlinks_mail_and_removes_its_own_records(
    client: TestClient, settings: Settings
) -> None:
    aid = client.post("/api/applications", json={"company": "A", "role": "B"}).json()["id"]
    folder = settings.snapshot_dir / f"application-{aid}"
    folder.mkdir(parents=True)
    (folder / "page.html").write_text("<p>listing</p>")
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            EmailEvent(
                job_application_id=aid,
                provider=EmailProvider.GMAIL,
                provider_message_id="x",
                sender="a",
                subject="b",
                received_at=NOW,
            )
        )
        session.add(
            JobSnapshot(
                job_application_id=aid,
                url="https://example.com",
                final_url="https://example.com",
                http_status=200,
                content_sha256="0" * 64,
                html_path=str(folder / "page.html"),
            )
        )
        session.commit()

    assert client.delete(f"/api/applications/{aid}").status_code == 204
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert session.exec(select(EmailEvent)).one().job_application_id is None
        assert not session.exec(select(JobSnapshot)).all()
        assert not session.exec(select(StatusEvent)).all()
    assert not folder.exists()


def test_migration_recovers_history_from_synced_mail(settings: Settings) -> None:
    settings.ensure_dirs()
    url = settings.resolved_database_url
    command.upgrade(alembic_config(url), "0004")
    with make_engine(url).begin() as db:
        db.execute(
            text(
                "INSERT INTO job_application (id, company, role, status, repost_count, created_at,"
                " updated_at) VALUES (1, 'A', 'B', 'Rejected', 0, '2026-01-01', '2026-01-01')"
            )
        )
        for i, detected in enumerate(["Applied", "Interview", "Rejected"]):
            db.execute(
                text(
                    "INSERT INTO email_event (job_application_id, provider, provider_message_id,"
                    " sender, subject, detected_status, received_at)"
                    " VALUES (1, 'gmail', :m, 's', 's', :d, :r)"
                ),
                {"m": str(i), "d": detected, "r": f"2026-01-0{i + 1} 00:00:00.000000"},
            )
    run_migrations(url)
    with Session(make_engine(url)) as session:
        events = session.exec(select(StatusEvent).order_by(StatusEvent.changed_at)).all()  # type: ignore[arg-type]
    assert [(e.to_status, e.source) for e in events] == [
        (S.INTERVIEW, StatusSource.EMAIL),
        (S.REJECTED, StatusSource.EMAIL),
    ]


@pytest.mark.parametrize("days", [None, 3650])
def test_demo_history_matches_demo_applications(days: int | None) -> None:
    from app.demo import demo_applications, demo_history

    applications = [JobApplication(id=i, **f) for i, f in enumerate(demo_applications(), 1)]
    ids = {a.company: a.id for a in applications}
    now = datetime.now(UTC)
    events = [StatusEvent(job_application_id=ids[f.pop("company")], **f) for f in demo_history(now)]
    for a in applications:
        last = [e for e in events if e.job_application_id == a.id][-1:]
        assert not last or last[0].to_status == a.status
    result = build_analytics(applications, events, [], {}, now, days)
    assert vars(result.funnel) == {
        "sent": 6,
        "replied": 3,
        "advanced": 3,
        "interviewed": 1,
        "offers": 0,
    }


def test_ungiving_up_by_hand_is_a_correction_too() -> None:
    events = [
        ev(1, S.OFFER, 6, frm=S.APPLIED),
        ev(1, S.GHOSTED, 5, frm=S.OFFER),
        ev(1, S.APPLIED, 4, frm=S.GHOSTED),
    ]
    journey = trace(app_(1, S.APPLIED), events)
    assert (journey.furthest, journey.replied) == (S.APPLIED, False)


def test_a_date_in_the_future_counts_this_week() -> None:
    a = build_analytics([app_(1, S.APPLIED, -40), app_(2, S.APPLIED, 1)], [], [], {}, NOW)
    assert [(w.starts_on, w.sent) for w in a.weeks] == [(date(2026, 6, 15), 2)]


def test_results_by_resume_come_from_the_recorded_changes(
    client: TestClient, seed_json: dict[str, Any]
) -> None:
    mid = client.post(
        "/api/master-resumes", json={"name": "Main", "structured_json": seed_json}
    ).json()["id"]
    for company, tailored in (("A", demo_tailoring(seed_json)), ("B", None), ("C", False)):
        aid = client.post(
            "/api/applications", json={"company": company, "role": "R", "status": "Applied"}
        ).json()["id"]
        if tailored is not False:
            body = {"master_id": mid, "job_application_id": aid, "tailored_json": tailored}
            assert client.post("/api/resumes/versions", json=body).status_code == 201
    for days in (None, 30):
        res = client.get("/api/analytics", params={"days": days} if days else {}).json()
        kinds = {r["company"]: (r["resume_kind"], r["master_name"]) for r in res["applications"]}
        assert kinds == {"A": ("tailored", "Main"), "B": ("as_is", "Main"), "C": ("none", None)}
