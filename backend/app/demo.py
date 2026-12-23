"""Demo data for trying the UI: a pipeline across stages and one tailored version.

The tailored version is built through the same guardrails as any other version, so if a
guardrail change would reject it, the demo test fails.
"""

from __future__ import annotations

import copy
from datetime import timedelta
from typing import Any

from app.models import ApplicationStatus, StatusSource, utcnow

DEMO_JD = """# Senior Platform Engineer, Payments Ledger

Quayside Payments moves money for 4,000 small businesses. The ledger team owns the services \
that record every movement exactly once.

## What you'll do
- Own Python services on Kubernetes that ingest payment events from Kafka.
- Keep PostgreSQL fast under month-end load; design schemas and migrations.
- Improve observability with OpenTelemetry and carry a share of on-call.
- Review designs and code with a small team.

## Nice to have
- Go or Rust, GraphQL, Terraform.
"""


def demo_applications() -> list[dict[str, Any]]:
    now = utcnow()

    def ago(days: int) -> Any:
        return now - timedelta(days=days)

    return [
        {
            "company": "Quayside Payments",
            "role": "Senior Platform Engineer",
            "status": ApplicationStatus.INTERVIEW,
            "job_url": "https://jobs.example.com/quayside/platform-ledger",
            "archived_jd_markdown": DEMO_JD,
            "jd_first_seen_at": ago(24),
            "applied_at": ago(19),
            "last_email_at": ago(2),
            "next_follow_up_at": now + timedelta(days=2),
        },
        {
            "company": "Tallgrass Health",
            "role": "Backend Engineer, Data Platform",
            "status": ApplicationStatus.OA,
            "job_url": "https://jobs.example.com/tallgrass/backend-data",
            "applied_at": ago(9),
            "last_email_at": ago(1),
            "next_follow_up_at": now + timedelta(days=4),
        },
        {
            "company": "Corvid Labs",
            "role": "Software Engineer II",
            "status": ApplicationStatus.APPLIED,
            "job_url": "https://jobs.example.com/corvid/swe2",
            "applied_at": ago(6),
            "next_follow_up_at": now + timedelta(days=1),
        },
        {
            "company": "Brightline Grid",
            "role": "Senior Backend Engineer",
            "status": ApplicationStatus.APPLIED,
            "applied_at": ago(16),
            "next_follow_up_at": ago(2),
        },
        {
            "company": "Fernway",
            "role": "Infrastructure Engineer",
            "status": ApplicationStatus.SAVED,
            "job_url": "https://jobs.example.com/fernway/infra",
            "jd_first_seen_at": ago(52),
            "repost_count": 3,
        },
        {
            "company": "Okapi Systems",
            "role": "Backend Engineer",
            "status": ApplicationStatus.REJECTED,
            "applied_at": ago(30),
            "last_email_at": ago(11),
        },
        {
            "company": "Marlow & Finch",
            "role": "Python Developer",
            "status": ApplicationStatus.GHOSTED,
            "applied_at": ago(47),
        },
    ]


def demo_tailoring(master: dict[str, Any]) -> dict[str, Any]:
    """Select, reorder and lightly edit the seed resume for the Quayside role."""
    doc = copy.deepcopy(master)
    basics = doc["basics"]
    basics["summary"] = (
        "Backend engineer with five years building data-heavy Python services, "
        "from schema design to on-call."
    )

    ledgerline = doc["experience"][0]
    b1, b2, b3, _mentoring = ledgerline["highlights"]
    b1 = dict(
        b1,
        text="Rebuilt the invoice reconciliation pipeline in Python and PostgreSQL, "
        "cutting the nightly batch from 3h 40m to 25m.",
    )
    ledgerline["highlights"] = [b2, b1, b3]  # Kafka work first; mentoring dropped

    doc["projects"] = [p for p in doc["projects"] if p["id"] != "proj.quarry"]

    languages, backend, infra = doc["skills"]
    languages = dict(languages, keywords=[k for k in languages["keywords"] if k != "Bash"])
    doc["skills"] = [backend, infra, languages]
    return doc


def demo_emails(now: Any) -> list[dict[str, Any]]:
    """Metadata of recruiting emails, as mail sync would have stored them."""
    return [
        {
            "company": "Quayside Payments",
            "provider_message_id": "demo-1",
            "sender": "Quayside Recruiting <jobs@quaysidepayments.com>",
            "subject": "Thanks for applying to Quayside Payments",
            "detected_status": "Applied",
            "received_at": now - timedelta(days=19),
            "classification_reason": 'confirmation: "Thanks for applying"',
            "match_reason": "sent from quaysidepayments.com",
        },
        {
            "company": "Quayside Payments",
            "provider_message_id": "demo-2",
            "sender": "Dana at Quayside <dana@quaysidepayments.com>",
            "subject": "Interview invitation: Senior Platform Engineer",
            "detected_status": "Interview",
            "received_at": now - timedelta(days=2),
            "classification_reason": 'interview: "Interview invitation: Senior Platform Engineer"',
            "match_reason": "sent from quaysidepayments.com",
        },
        {
            "company": None,
            "provider_message_id": "demo-3",
            "sender": "Harbor Analytics <no-reply@ashbyhq.com>",
            "subject": "Harbor Analytics: we received your application",
            "detected_status": "Applied",
            "received_at": now - timedelta(days=1),
            "classification_reason": 'confirmation: "we received your application"',
            "match_reason": None,
        },
    ]


def demo_history(now: Any) -> list[dict[str, Any]]:
    """Status changes behind the demo pipeline, as the app would have recorded them."""

    def step(
        company: str, to: ApplicationStatus, days: int, source: StatusSource
    ) -> dict[str, Any]:
        return {
            "company": company,
            "to_status": to,
            "source": source,
            "changed_at": now - timedelta(days=days),
        }

    manual, email = StatusSource.MANUAL, StatusSource.EMAIL
    return [
        step("Quayside Payments", ApplicationStatus.APPLIED, 19, manual),
        step("Quayside Payments", ApplicationStatus.INTERVIEW, 2, email),
        step("Tallgrass Health", ApplicationStatus.APPLIED, 9, manual),
        step("Tallgrass Health", ApplicationStatus.OA, 1, manual),
        step("Corvid Labs", ApplicationStatus.APPLIED, 6, manual),
        step("Brightline Grid", ApplicationStatus.APPLIED, 16, manual),
        # Rejected now, but only after an assessment: the current status alone loses that.
        step("Okapi Systems", ApplicationStatus.APPLIED, 30, manual),
        step("Okapi Systems", ApplicationStatus.OA, 21, manual),
        step("Okapi Systems", ApplicationStatus.REJECTED, 11, manual),
        step("Marlow & Finch", ApplicationStatus.APPLIED, 47, manual),
        step("Marlow & Finch", ApplicationStatus.GHOSTED, 5, manual),
    ]


DEMO_GITHUB = "jrivera--stint-demo"


def demo_repos(now: Any) -> list[dict[str, Any]]:
    """The made-up person's public projects, as GitHub would list them."""

    def repo(name: str, description: str, topics: list[str], days: int, **more: Any) -> Any:
        return {
            "name": name,
            "full_name": f"{DEMO_GITHUB}/{name}",
            "url": f"https://github.com/{DEMO_GITHUB}/{name}",
            "description": description,
            "topics": topics,
            "pushed_at": (now - timedelta(days=days)).isoformat(),
            "fork": False,
            "archived": False,
            **more,
        }

    return [
        repo(
            "tidepool",
            "Rate limiter library for asyncio services, backed by Redis.",
            ["asyncio", "redis", "rate-limiting"],
            12,
            language="Python",
            stars=1100,
            languages={"Python": 84_000, "Lua": 3_100},
        ),
        repo(
            "quarry",
            "Command-line tool that diffs two PostgreSQL schemas and writes the migration.",
            ["postgresql", "migrations"],
            64,
            language="Go",
            stars=212,
            languages={"Go": 61_000},
        ),
    ]
