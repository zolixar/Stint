"""Job applications: the pipeline, listing snapshots and ghost-job signals."""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response, status
from fastapi.responses import PlainTextResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError
from sqlmodel import Session, col, func, select

from app.api.deps import SessionDep, SettingsDep, TransportDep, first_master, get_or_404
from app.config import Settings
from app.models import (
    ApplicationStatus,
    JobApplication,
    JobSnapshot,
    MasterResume,
    ResumeVersion,
    StatusEvent,
    StatusSource,
    utcnow,
)
from app.schemas.api import (
    ApplicationCreate,
    ApplicationRead,
    ApplicationUpdate,
    GitHubMatchesRead,
    ListingRead,
    ListingRequest,
    RepoMatchRead,
    SnapshotRead,
    SnapshotRequest,
)
from app.schemas.resume import ResumeDocument
from app.services.ats import jd_keywords
from app.services.github import (
    GitHubError,
    clean_username,
    fetch_repos,
    github_username_from_profiles,
    match_repos,
    pushed_at,
)
from app.services.pipeline import change_status, erase_application_files, erase_applications
from app.services.snapshot import (
    MAX_DESCRIPTION,
    REPOST_SIMILARITY,
    Extracted,
    SnapshotError,
    assess_ghost,
    find_reposts,
    jd_similarity,
    read_listing,
    reposts_across_snapshots,
    take_snapshot,
)

router = APIRouter(prefix="/api/applications", tags=["applications"])


def _get(session: Session, application_id: int) -> JobApplication:
    return get_or_404(session, JobApplication, application_id, "application")


def _snapshots(session: Session, application_id: int) -> list[JobSnapshot]:
    return list(
        session.exec(
            select(JobSnapshot)
            .where(JobSnapshot.job_application_id == application_id)
            .order_by(col(JobSnapshot.fetched_at))
        ).all()
    )


def _read_all(session: Session, applications: Sequence[JobApplication]) -> list[ApplicationRead]:
    """With version counts and latest snapshots, in two queries however many there are."""
    ids = [a.id for a in applications]
    versions = Counter(
        session.exec(
            select(ResumeVersion.job_application_id).where(
                col(ResumeVersion.job_application_id).in_(ids)
            )
        ).all()
    )
    snapshots = session.exec(
        select(JobSnapshot)
        .where(col(JobSnapshot.job_application_id).in_(ids))
        .order_by(col(JobSnapshot.fetched_at), col(JobSnapshot.id))
    ).all()
    latest = {s.job_application_id: s for s in snapshots}
    return [
        ApplicationRead(
            **a.model_dump(),
            version_count=versions[a.id],
            listing_state=latest[a.id].listing_state.value if a.id in latest else None,
            ghost=assess_ghost(a, latest.get(a.id or 0)),
        )
        for a in applications
    ]


def _read(session: Session, application: JobApplication) -> ApplicationRead:
    return _read_all(session, [application])[0]


def _own_first_seen(
    application: JobApplication, snapshots: Sequence[JobSnapshot]
) -> datetime | None:
    """When this listing was first seen going by this application alone: its saved pages, or
    else when it was added with its text."""
    dates = [
        d
        for s in snapshots
        if s.http_status < 400 and (s.has_text or s.date_posted)
        for d in (s.date_posted, s.fetched_at)
        if d
    ]
    if dates:
        return min(dates)
    return application.created_at if application.archived_jd_markdown else None


def _refresh_signals(
    session: Session,
    targets: Sequence[JobApplication],
    all_apps: list[JobApplication],
    borrowed: datetime | None = None,
    source: JobApplication | None = None,
) -> None:
    """Recount reposts and take the earliest first-seen date among matching applications.
    ``borrowed`` is the date that ``source`` had, which may not match any more: any other target
    that took its date from there goes back to its own."""
    snapshots: dict[int, list[JobSnapshot]] = defaultdict(list)
    for s in session.exec(
        select(JobSnapshot)
        .where(col(JobSnapshot.job_application_id).in_([t.id for t in targets]))
        .order_by(col(JobSnapshot.fetched_at))
    ).all():
        snapshots[s.job_application_id].append(s)
    own: dict[int, datetime | None] = {}
    for target in targets:
        assert target.id is not None
        if borrowed and target is not source and target.jd_first_seen_at == borrowed:
            first = _own_first_seen(target, snapshots[target.id])
            own[target.id] = max(first, borrowed) if first else None
        else:
            own[target.id] = target.jd_first_seen_at
    for target in targets:
        assert target.id is not None
        reposts = find_reposts(target, all_apps)
        target.repost_count = len(reposts) + reposts_across_snapshots(snapshots[target.id])
        others = (own.get(o.id or 0, o.jd_first_seen_at) for o in reposts)
        target.jd_first_seen_at = min((d for d in (own[target.id], *others) if d), default=None)
        session.add(target)


def refresh_listing_signals(
    session: Session,
    application: JobApplication,
    *,
    also_refresh: Sequence[JobApplication] = (),
    borrowed: datetime | None = None,
) -> None:
    """After ``application`` changed: update it, what matches it now, and what matched before."""
    all_apps = list(session.exec(select(JobApplication)).all())
    targets = {a.id: a for a in (application, *find_reposts(application, all_apps), *also_refresh)}
    _refresh_signals(session, list(targets.values()), all_apps, borrowed, application)


@router.get("", response_model=list[ApplicationRead])
def list_applications(
    session: SessionDep,
    status_filter: Annotated[ApplicationStatus | None, Query(alias="status")] = None,
) -> list[ApplicationRead]:
    query = select(JobApplication).order_by(col(JobApplication.updated_at).desc())
    if status_filter is not None:
        query = query.where(JobApplication.status == status_filter)
    return _read_all(session, session.exec(query).all())


@router.post("", response_model=ApplicationRead, status_code=status.HTTP_201_CREATED)
def create_application(body: ApplicationCreate, session: SessionDep) -> ApplicationRead:
    now = utcnow()
    application = JobApplication(**body.model_dump(exclude_unset=True))
    if application.archived_jd_markdown and application.jd_first_seen_at is None:
        application.jd_first_seen_at = now
    if application.status != ApplicationStatus.SAVED and application.applied_at is None:
        application.applied_at = now
    session.add(application)
    session.flush()
    assert application.id is not None
    # Use applied_at when backdating an application so earlier emails still replay in order.
    event_time = (
        application.applied_at
        if application.applied_at and application.status != ApplicationStatus.SAVED
        else now
    )
    session.add(
        StatusEvent(
            job_application_id=application.id,
            to_status=application.status,
            source=StatusSource.MANUAL,
            changed_at=event_time,
        )
    )
    if application.archived_jd_markdown:
        refresh_listing_signals(session, application)
    session.commit()
    session.refresh(application)
    return _read(session, application)


@router.post("/read-listing", response_model=ListingRead)
def read_job_listing(body: ListingRequest, transport: TransportDep) -> ListingRead:
    """Open a job page to fill in a new application. Nothing is saved."""
    return read_listing(body.url, transport=transport)


@router.get("/{application_id}", response_model=ApplicationRead)
def get_application(application_id: int, session: SessionDep) -> ApplicationRead:
    return _read(session, _get(session, application_id))


def _change_status(
    session: Session,
    application: JobApplication,
    to: ApplicationStatus,
    applied_at: datetime | None,
    now: datetime,
) -> None:
    """Record the step when it happened. "I applied last Tuesday" is a step from last Tuesday,
    even when you say so today, so mail that arrived since then still counts after it."""
    sent_earlier = (
        application.status == ApplicationStatus.SAVED
        and to != ApplicationStatus.SAVED
        and applied_at is not None
        and applied_at < now
    )
    if sent_earlier and applied_at is not None:
        change_status(session, application, ApplicationStatus.APPLIED, applied_at)
    change_status(session, application, to, now)


@router.patch("/{application_id}", response_model=ApplicationRead)
def update_application(
    application_id: int, body: ApplicationUpdate, session: SessionDep
) -> ApplicationRead:
    application = _get(session, application_id)
    changes = body.model_dump(exclude_unset=True)
    now = utcnow()
    listing_changed = "archived_jd_markdown" in changes or "company" in changes
    old_peers = (
        find_reposts(application, session.exec(select(JobApplication)).all())
        if listing_changed
        else []
    )
    old_text, old_first_seen = application.archived_jd_markdown, application.jd_first_seen_at
    new_status = changes.pop("status", None)
    for key, value in changes.items():
        setattr(application, key, value)
    if new_status is not None:
        _change_status(session, application, new_status, changes.get("applied_at"), now)
    if "archived_jd_markdown" in changes:
        text = application.archived_jd_markdown
        if not text:
            application.jd_first_seen_at = _own_first_seen(
                application, _snapshots(session, application_id)
            )
        elif application.jd_first_seen_at is None or (
            old_text and jd_similarity(old_text, text) < REPOST_SIMILARITY
        ):
            application.jd_first_seen_at = now  # another listing, first seen today
    elif "company" in changes and any(p.jd_first_seen_at == old_first_seen for p in old_peers):
        application.jd_first_seen_at = _own_first_seen(
            application, _snapshots(session, application_id)
        )
    if listing_changed:
        refresh_listing_signals(
            session, application, also_refresh=old_peers, borrowed=old_first_seen
        )
    application.updated_at = now
    session.add(application)
    session.commit()
    session.refresh(application)
    return _read(session, application)


@router.delete("/{application_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_application(application_id: int, session: SessionDep, settings: SettingsDep) -> Response:
    """Delete the application with its history and saved listing pages. Emails and PDFs that
    were linked to it stay, unlinked."""
    application = _get(session, application_id)
    linked = session.exec(
        select(func.count())
        .select_from(ResumeVersion)
        .where(ResumeVersion.job_application_id == application_id)
    ).one()
    if linked:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This application can't be deleted: it's your record of the resume you made for it.",
        )
    peers = find_reposts(application, session.exec(select(JobApplication)).all())
    first_seen = application.jd_first_seen_at
    try:
        erase_applications(session, [application_id])
        remaining = list(session.exec(select(JobApplication)).all())
        _refresh_signals(session, peers, remaining, borrowed=first_seen)
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This application can't be deleted: a version was just made for it.",
        ) from exc
    erase_application_files(settings, [application_id])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --------------------------------------------------------------------------- snapshots


@router.post("/{application_id}/snapshot", response_model=SnapshotRead, status_code=201)
def snapshot_listing(
    application_id: int,
    body: SnapshotRequest,
    session: SessionDep,
    settings: SettingsDep,
    transport: TransportDep,
) -> JobSnapshot:
    """Fetch the listing now and keep its HTML and text on disk."""
    application = _get(session, application_id)
    url = body.url or application.job_url
    if not url:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Add the link to the listing first."
        )
    try:
        snapshot, extracted = take_snapshot(settings, application, url, transport=transport)
    except SnapshotError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    files = [settings.locate(p) for p in (snapshot.html_path, snapshot.markdown_path) if p]
    try:
        _record_snapshot(session, application, snapshot, extracted, url, body.use_as_description)
    except Exception as exc:
        session.rollback()
        for path in files:
            path.unlink(missing_ok=True)
        if isinstance(exc, (IntegrityError, StaleDataError)):
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, "This application was just deleted."
            ) from exc
        raise
    session.refresh(snapshot)
    return snapshot


def _record_snapshot(
    session: Session,
    application: JobApplication,
    snapshot: JobSnapshot,
    extracted: Extracted,
    url: str,
    use_text: bool | None,
) -> None:
    session.add(snapshot)
    now = utcnow()
    old_peers = find_reposts(application, session.exec(select(JobApplication)).all())
    old_text, old_first_seen = application.archived_jd_markdown, application.jd_first_seen_at
    application.job_url = application.job_url or url
    if use_text is None:
        use_text = not application.archived_jd_markdown
    if use_text and extracted.markdown:
        application.archived_jd_markdown = extracted.markdown[:MAX_DESCRIPTION]
        if old_text and jd_similarity(old_text, extracted.markdown) < REPOST_SIMILARITY:
            application.jd_first_seen_at = None  # that date was for another text
    if snapshot.http_status < 400 and (extracted.markdown or extracted.date_posted):
        first_seen = [d for d in (application.jd_first_seen_at, extracted.date_posted, now) if d]
        application.jd_first_seen_at = min(first_seen)
    session.flush()
    refresh_listing_signals(session, application, also_refresh=old_peers, borrowed=old_first_seen)
    application.updated_at = now
    session.add(application)
    session.commit()


@router.get("/{application_id}/snapshots", response_model=list[SnapshotRead])
def list_snapshots(application_id: int, session: SessionDep) -> list[JobSnapshot]:
    _get(session, application_id)
    return _snapshots(session, application_id)[::-1]


def _snapshot_file(
    session: Session, settings: Settings, application_id: int, snapshot_id: int, kind: str
) -> Path:
    snapshot = session.get(JobSnapshot, snapshot_id)
    if snapshot is None or snapshot.job_application_id != application_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"snapshot {snapshot_id} not found")
    raw = snapshot.markdown_path if kind == "markdown" else snapshot.html_path
    path = settings.locate(raw) if raw else None
    if path is None or not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "this snapshot has no saved file")
    return path


@router.get("/{application_id}/snapshots/{snapshot_id}/text", response_class=PlainTextResponse)
def snapshot_text(
    application_id: int, snapshot_id: int, session: SessionDep, settings: SettingsDep
) -> str:
    path = _snapshot_file(session, settings, application_id, snapshot_id, "markdown")
    return path.read_text("utf-8")


@router.get("/{application_id}/snapshots/{snapshot_id}/html")
def snapshot_html(
    application_id: int, snapshot_id: int, session: SessionDep, settings: SettingsDep
) -> Response:
    """The raw page, as plain text. Served as HTML it would run the job board's scripts on
    Stint's own origin, so it is never rendered."""
    path = _snapshot_file(session, settings, application_id, snapshot_id, "html")
    return Response(
        path.read_bytes(),
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="listing-{snapshot_id}.html"',
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
        },
    )


# --------------------------------------------------------------------------- GitHub


@router.get("/{application_id}/github-matches", response_model=GitHubMatchesRead)
def github_matches(
    application_id: int,
    session: SessionDep,
    settings: SettingsDep,
    transport: TransportDep,
    username: str | None = None,
    master_id: int | None = None,
    refresh: bool = False,
) -> GitHubMatchesRead:
    """Your public repositories that best show what this job asks for."""
    application = _get(session, application_id)
    if not application.archived_jd_markdown:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Save the job description first. Your projects are matched against it.",
        )
    master_row = (
        session.get(MasterResume, master_id) if master_id is not None else first_master(session)
    )
    if master_row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Add your resume first.")
    master = ResumeDocument.model_validate(master_row.structured_json)
    username = username or github_username_from_profiles(master.basics.profiles)
    if not username:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "No GitHub username: add a link to your GitHub profile to your resume.",
        )
    try:
        repos, fetched_at, cached = fetch_repos(
            username, settings, transport=transport, refresh=refresh
        )
    except GitHubError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    keywords = jd_keywords(application.archived_jd_markdown, master)
    return GitHubMatchesRead(
        username=clean_username(username),
        fetched_at=fetched_at,
        cached=cached,
        jd_keywords=keywords,
        matches=[
            RepoMatchRead(
                name=m.repo.name,
                url=m.repo.url,
                description=m.repo.description,
                stars=m.repo.stars,
                pushed_at=pushed_at(m.repo),
                languages=sorted(m.repo.languages, key=m.repo.languages.__getitem__, reverse=True),
                score=m.score,
                matched=m.matched,
                reasons=m.reasons,
            )
            for m in match_repos(repos, keywords)
        ],
    )
