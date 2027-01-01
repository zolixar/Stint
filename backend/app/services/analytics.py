"""Response rates and the conversion funnel, worked out from recorded status changes.

Nothing here is modelled or predicted: every number is a count of applications, and each
application's row is returned too, so any figure can be traced to the ones behind it.

How far an application got comes from its history, not its current status, because
"Rejected" alone doesn't say whether there was an interview first. Moving an application
back by hand counts as correcting a mistake, so it takes the later stage away again.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from statistics import median
from typing import Any

from app.models import (
    STAGE_RANK,
    ApplicationStatus,
    JobApplication,
    StatusEvent,
    StatusSource,
)
from app.schemas.analytics import (
    AnalyticsRead,
    FunnelRead,
    Outcome,
    ResumeGroupRead,
    ResumeKind,
    SentRead,
    WeekRead,
)
from app.schemas.diff import DiffStats

S = ApplicationStatus
REPLY_WINDOW_DAYS = 30
"""An application with no reply is "waiting" until this many days after it was sent."""
MAX_WEEKS = 12


@dataclass(frozen=True)
class VersionFacts:
    """What counts about a resume version, without the resume in it."""

    id: int
    master_id: int
    job_application_id: int | None
    has_pdf: bool
    created_at: datetime
    diff_stats: dict[str, Any] | None

    @property
    def kind(self) -> ResumeKind:
        if self.diff_stats is None:
            return "as_is"
        return "as_is" if DiffStats.model_validate(self.diff_stats).is_identical else "tailored"


@dataclass
class Journey:
    furthest: ApplicationStatus
    replied: bool
    first_reply_at: datetime | None


def trace(application: JobApplication, events: Iterable[StatusEvent]) -> Journey:
    """Replay an application's history into the furthest stage it reached."""
    furthest = 0
    rejected = False
    first_reply: datetime | None = None
    for e in sorted(events, key=lambda e: (e.changed_at, e.id or 0)):
        from_rank = STAGE_RANK.get(e.from_status, 0) if e.from_status is not None else 0
        if e.from_status is not None:
            furthest = max(furthest, from_rank)
        if e.to_status == S.REJECTED:
            rejected = True
        elif e.to_status in STAGE_RANK:
            rank = STAGE_RANK[e.to_status]
            # Only a manual *backward* correction (e.g. Offer -> Applied, Rejected -> Applied, or
            # Offer -> Ghosted -> Applied) rewinds the furthest stage. An ordinary forward step
            # (Saved -> Applied) whose timestamp happens to sit after a backdated synced email
            # must not erase that reply.
            is_manual_correction = e.source == StatusSource.MANUAL and (
                (e.from_status is not None and from_rank > rank)
                or e.from_status in (S.REJECTED, S.GHOSTED)
            )
            if is_manual_correction:
                furthest, rejected = rank, False
            else:
                furthest = max(furthest, rank)
        heard_back = rejected or furthest >= STAGE_RANK[S.OA]
        first_reply = (first_reply or e.changed_at) if heard_back else None

    if application.status in STAGE_RANK:
        furthest, rejected = max(furthest, STAGE_RANK[application.status]), False
    elif application.status == S.REJECTED:
        rejected = True
    else:
        rejected = False
    furthest_sent = max(furthest, STAGE_RANK[S.APPLIED])
    stage = next(s for s, rank in STAGE_RANK.items() if rank == furthest_sent)
    replied = rejected or furthest >= STAGE_RANK[S.OA]
    return Journey(stage, replied, first_reply if replied else None)


def linked_version(versions: Iterable[VersionFacts]) -> VersionFacts | None:
    """The newest version compiled to a PDF; a draft only counts when there is nothing else. It is
    the one Stint links to the application, not proof of what was sent."""
    return max(versions, key=lambda v: (v.has_pdf, v.created_at, v.id), default=None)


def _funnel(rows: Iterable[SentRead]) -> FunnelRead:
    rows = list(rows)

    def reached(stage: ApplicationStatus) -> int:
        return sum(STAGE_RANK[r.furthest] >= STAGE_RANK[stage] for r in rows)

    return FunnelRead(
        sent=len(rows),
        replied=sum(r.outcome == "replied" for r in rows),
        advanced=reached(S.OA),
        interviewed=reached(S.INTERVIEW),
        offers=reached(S.OFFER),
    )


def _weeks(rows: Sequence[SentRead], now: datetime) -> list[WeekRead]:
    """Applications by the week they were sent, without gaps, up to the current week. A date in
    the future is a slip of the hand and counts in the current week."""
    if not rows:
        return []

    def monday(d: datetime) -> date:
        local = min(d, now).astimezone()  # this machine's calendar, as the dates on screen are
        return local.date() - timedelta(days=local.weekday())

    last = monday(now)
    first = max(min(monday(r.applied_at) for r in rows), last - timedelta(weeks=MAX_WEEKS - 1))
    weeks = [
        WeekRead(starts_on=first + timedelta(weeks=i), sent=0, replied=0)
        for i in range((last - first).days // 7 + 1)
    ]
    by_start = {w.starts_on: w for w in weeks}
    for r in rows:
        if week := by_start.get(monday(r.applied_at)):
            week.sent += 1
            week.replied += r.outcome == "replied"
    return weeks


def build_analytics(
    applications: Iterable[JobApplication],
    events: Iterable[StatusEvent],
    versions: Iterable[VersionFacts],
    master_names: dict[int, str],
    now: datetime,
    days: int | None = None,
) -> AnalyticsRead:
    events_of: dict[int, list[StatusEvent]] = defaultdict(list)
    for e in events:
        events_of[e.job_application_id].append(e)
    versions_of: dict[int | None, list[VersionFacts]] = defaultdict(list)
    for v in versions:
        versions_of[v.job_application_id].append(v)

    rows: list[SentRead] = []
    for a in applications:
        if a.applied_at is None or a.status == S.SAVED:
            continue  # not sent
        if days is not None and a.applied_at < now - timedelta(days=days):
            continue
        assert a.id is not None
        journey = trace(a, events_of[a.id])
        age = (now - a.applied_at).days
        outcome: Outcome = "waiting"
        if journey.replied:
            outcome = "replied"
        elif a.status == S.GHOSTED or age >= REPLY_WINDOW_DAYS:
            outcome = "no_reply"
        waited = (journey.first_reply_at - a.applied_at).days if journey.first_reply_at else None
        version = linked_version(versions_of[a.id])
        rows.append(
            SentRead(
                application_id=a.id,
                sample=a.sample,
                company=a.company,
                role=a.role,
                status=a.status,
                applied_at=a.applied_at,
                furthest=journey.furthest,
                outcome=outcome,
                # Negative when the applied date was filled in after the reply: not a wait.
                days_to_reply=waited if waited is not None and waited >= 0 else None,
                version_id=version.id if version else None,
                master_id=version.master_id if version else None,
                master_name=master_names.get(version.master_id) if version else None,
                resume_kind=version.kind if version else "none",
            )
        )
    rows.sort(key=lambda r: r.applied_at, reverse=True)

    groups: dict[tuple[int | None, ResumeKind], list[SentRead]] = defaultdict(list)
    for r in rows:
        groups[(r.master_id, r.resume_kind)].append(r)
    order = {"tailored": 0, "as_is": 1, "none": 2}
    waits = [r.days_to_reply for r in rows if r.days_to_reply is not None]
    return AnalyticsRead(
        funnel=_funnel(rows),
        waiting=sum(r.outcome == "waiting" for r in rows),
        no_reply=sum(r.outcome == "no_reply" for r in rows),
        median_days_to_reply=median(waits) if waits else None,
        reply_times_known=len(waits),
        reply_window_days=REPLY_WINDOW_DAYS,
        sample_applications=sum(r.sample for r in rows),
        by_resume=[
            ResumeGroupRead(
                kind=kind,
                master_id=master_id,
                master_name=group[0].master_name,
                funnel=_funnel(group),
            )
            for (master_id, kind), group in sorted(
                groups.items(), key=lambda g: (order[g[0][1]], g[0][0] or 0)
            )
        ],
        weeks=_weeks(rows, now),
        applications=rows,
    )
