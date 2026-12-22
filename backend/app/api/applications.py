"""Job applications: the pipeline, listing snapshots and ghost-job signals."""

from __future__ import annotations

import shutil
from collections import Counter
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response, status
from fastapi.responses import PlainTextResponse
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, delete, func, select, update

from app.api.deps import SessionDep, SettingsDep, TransportDep, first_master, get_or_404
from app.models import (
    ApplicationStatus,
    EmailEvent,
    JobApplication,
    JobSnapshot,
    LibraryFile,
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
    RepoMatchRead,
    SnapshotRead,
    SnapshotRequest,
)
from app.schemas.resume import ResumeDocument
from app.services.ats import jd_keywords
from app.services.github import (
    GitHubError,
    fetch_repos,
    github_username_from_profiles,
    match_repos,
)
from app.services.pipeline import change_status
from app.services.snapshot import (
    SnapshotError,
    assess_ghost,
    find_reposts,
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


def _refresh_one(
    session: Session, target: JobApplication, all_apps: list[JobApplication]
) -> None:
    assert target.id is not None
    reposts = find_reposts(target, all_apps)
    target.repost_count = len(reposts) + reposts_across_snapshots(_snapshots(session, target.id))
    seen = [d for d in [target.jd_first_seen_at, *(o.jd_first_seen_at for o in reposts)] if d]
    if seen:
        target.jd_first_seen_at = min(seen)
    session.add(target)


def refresh_listing_signals(
    session: Session,
    application: JobApplication,
    *,
    also_refresh: list[JobApplication] | None = None,
) -> None:
    """Recount reposts and carry the earliest first-seen date across matching applications."""
    assert application.id is not None
    all_apps = list(session.exec(select(JobApplication)).all())
    reposts = find_reposts(application, all_apps)
    targets: dict[int, JobApplication] = {application.id: application}
    for peer in [*reposts, *(also_refresh or [])]:
        if peer.id is not None:
            targets[peer.id] = peer
    for target in targets.values():
        _refresh_one(session, target, all_apps)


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


@router.get("/{application_id}", response_model=ApplicationRead)
def get_application(application_id: int, session: SessionDep) -> ApplicationRead:
    return _read(session, _get(session, application_id))


@router.patch("/{application_id}", response_model=ApplicationRead)
def update_application(
    application_id: int, body: ApplicationUpdate, session: SessionDep
) -> ApplicationRead:
    application = _get(session, application_id)
    changes = body.model_dump(exclude_unset=True)
    now = utcnow()
    old_peers = (
        find_reposts(application, session.exec(select(JobApplication)).all())
        if "archived_jd_markdown" in changes or "company" in changes
        else []
    )
    new_status = changes.pop("status", None)
    for key, value in changes.items():
        setattr(application, key, value)
    if new_status is not None:
        change_status(session, application, new_status, now)
    if changes.get("archived_jd_markdown") and application.jd_first_seen_at is None:
        application.jd_first_seen_at = now
    if "archived_jd_markdown" in changes or "company" in changes:
        refresh_listing_signals(session, application, also_refresh=old_peers)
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
            f"application {application_id} has {linked} resume version(s) attached; they record "
            "what was sent, so the application cannot be deleted.",
        )
    peers = find_reposts(application, session.exec(select(JobApplication)).all())
    for model in (EmailEvent, LibraryFile):
        session.exec(
            update(model)
            .where(col(model.job_application_id) == application_id)
            .values(job_application_id=None, match_reason=None)
        )
    for owned in (StatusEvent, JobSnapshot):
        session.exec(delete(owned).where(col(owned.job_application_id) == application_id))
    session.delete(application)
    try:
        session.flush()
        remaining = list(session.exec(select(JobApplication)).all())
        for peer in peers:
            if peer.id is not None:
                _refresh_one(session, peer, remaining)
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"application {application_id} has linked resume versions and cannot be deleted.",
        ) from exc
    shutil.rmtree(settings.snapshot_dir / f"application-{application_id}", ignore_errors=True)
    (settings.data_dir / "briefs" / f"application-{application_id}.pdf").unlink(missing_ok=True)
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
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Add the listing URL first, then snapshot it."
        )
    try:
        snapshot, extracted = take_snapshot(settings, application, url, transport=transport)
    except SnapshotError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    session.add(snapshot)

    now = utcnow()
    application.job_url = application.job_url or url
    use_text = body.use_as_description
    if use_text is None:
        use_text = not application.archived_jd_markdown
    if use_text and extracted.markdown:
        application.archived_jd_markdown = extracted.markdown
    if snapshot.http_status < 400 and (extracted.markdown or extracted.date_posted):
        first_seen = [d for d in (application.jd_first_seen_at, extracted.date_posted, now) if d]
        application.jd_first_seen_at = min(first_seen)
    session.flush()
    refresh_listing_signals(session, application)
    application.updated_at = now
    session.add(application)
    session.commit()
    session.refresh(snapshot)
    return snapshot


@router.get("/{application_id}/snapshots", response_model=list[SnapshotRead])
def list_snapshots(application_id: int, session: SessionDep) -> list[JobSnapshot]:
    _get(session, application_id)
    return _snapshots(session, application_id)[::-1]


def _snapshot_file(session: Session, application_id: int, snapshot_id: int, kind: str) -> Path:
    snapshot = session.get(JobSnapshot, snapshot_id)
    if snapshot is None or snapshot.job_application_id != application_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"snapshot {snapshot_id} not found")
    raw = snapshot.markdown_path if kind == "markdown" else snapshot.html_path
    if not raw or not Path(raw).is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "this snapshot has no saved file")
    return Path(raw)


@router.get("/{application_id}/snapshots/{snapshot_id}/text", response_class=PlainTextResponse)
def snapshot_text(application_id: int, snapshot_id: int, session: SessionDep) -> str:
    return _snapshot_file(session, application_id, snapshot_id, "markdown").read_text("utf-8")


@router.get("/{application_id}/snapshots/{snapshot_id}/html")
def snapshot_html(application_id: int, snapshot_id: int, session: SessionDep) -> Response:
    """The raw page, as plain text. Served as HTML it would run the job board's scripts on
    Stint's own origin, so it is never rendered."""
    path = _snapshot_file(session, application_id, snapshot_id, "html")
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
            "Save the job description first; repositories are matched against it.",
        )
    master_row = (
        session.get(MasterResume, master_id)
        if master_id is not None
        else first_master(session)
    )
    if master_row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Add a master resume first.")
    master = ResumeDocument.model_validate(master_row.structured_json)
    username = username or github_username_from_profiles(master.basics.profiles)
    if not username:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "No GitHub username: add a GitHub profile to the master resume or pass ?username=.",
        )
    try:
        repos, fetched_at, cached = fetch_repos(
            username, settings, transport=transport, refresh=refresh
        )
    except GitHubError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    keywords = jd_keywords(application.archived_jd_markdown, master)
    return GitHubMatchesRead(
        username=username,
        fetched_at=fetched_at,
        cached=cached,
        jd_keywords=keywords,
        matches=[
            RepoMatchRead(
                name=m.repo.name,
                url=m.repo.url,
                description=m.repo.description,
                stars=m.repo.stars,
                pushed_at=datetime.fromisoformat(m.repo.pushed_at),
                languages=sorted(m.repo.languages, key=m.repo.languages.__getitem__, reverse=True),
                score=m.score,
                matched=m.matched,
                reasons=m.reasons,
            )
            for m in match_repos(repos, keywords)
        ],
    )
