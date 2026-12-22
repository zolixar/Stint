"""Response rates and the conversion funnel."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query
from sqlmodel import select

from app.api.deps import SessionDep
from app.models import JobApplication, MasterResume, ResumeVersion, StatusEvent, utcnow
from app.schemas.analytics import AnalyticsRead
from app.services.analytics import build_analytics

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("", response_model=AnalyticsRead)
def get_analytics(
    session: SessionDep, days: Annotated[int | None, Query(ge=1, le=3650)] = None
) -> AnalyticsRead:
    """Counts over applications sent in the last `days` (all of them when omitted)."""
    return build_analytics(
        session.exec(select(JobApplication)).all(),
        session.exec(select(StatusEvent)).all(),
        session.exec(select(ResumeVersion)).all(),
        session.exec(select(MasterResume)).all(),
        utcnow(),
        days,
    )
