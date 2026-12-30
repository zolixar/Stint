"""Response rates and the conversion funnel."""

from __future__ import annotations

from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import select as select_columns
from sqlalchemy.orm import load_only
from sqlmodel import col, select

from app.api.deps import SessionDep
from app.models import (
    ApplicationStatus,
    JobApplication,
    MasterResume,
    ResumeVersion,
    StatusEvent,
    utcnow,
)
from app.schemas.analytics import AnalyticsRead
from app.services.analytics import VersionFacts, build_analytics

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("", response_model=AnalyticsRead)
def get_analytics(
    session: SessionDep, days: Annotated[int | None, Query(ge=1, le=3650)] = None
) -> AnalyticsRead:
    """Counts over applications sent in the last `days` (all of them when omitted)."""
    now = utcnow()
    # Job descriptions and resumes are the bulk of the database, and no number needs them.
    sent = (
        select(JobApplication)
        .where(
            col(JobApplication.applied_at).is_not(None),
            JobApplication.status != ApplicationStatus.SAVED,
        )
        .options(
            load_only(
                JobApplication.company,  # type: ignore[arg-type]
                JobApplication.role,  # type: ignore[arg-type]
                JobApplication.status,  # type: ignore[arg-type]
                JobApplication.applied_at,  # type: ignore[arg-type]
            )
        )
    )
    if days is not None:
        sent = sent.where(col(JobApplication.applied_at) >= now - timedelta(days=days))
    applications = session.exec(sent).all()
    ids = [a.id for a in applications if a.id is not None]
    events = (
        session.exec(
            select(StatusEvent).where(col(StatusEvent.job_application_id).in_(ids))
        ).all()
        if ids
        else []
    )
    version_rows: list[VersionFacts] = (
        [
            VersionFacts(*row)  # type: ignore[arg-type]
            for row in session.connection().execute(
                select_columns(
                    col(ResumeVersion.id),
                    col(ResumeVersion.master_id),
                    col(ResumeVersion.job_application_id),
                    col(ResumeVersion.pdf_sha256).is_not(None),
                    col(ResumeVersion.created_at),
                    col(ResumeVersion.diff_summary)["stats"],
                ).where(col(ResumeVersion.job_application_id).in_(ids))
            )
        ]
        if ids
        else []
    )
    return build_analytics(
        applications,
        events,
        version_rows,
        dict(session.exec(select(col(MasterResume.id), MasterResume.name)).all()),  # type: ignore[arg-type]
        now,
        days,
    )
