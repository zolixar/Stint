"""POST /api/resumes/tailor: propose a tailored version for approval. Nothing is stored."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from app.api.deps import SessionDep, TailoringDep, get_or_404
from app.models import JobApplication, MasterResume
from app.schemas.resume import ResumeDocument
from app.schemas.tailor import TailorPlan, TailorProposal, TailorRequest
from app.services.llm import (
    LLMProvider,
    OllamaProvider,
    ProviderUnavailable,
    provider_from_settings,
)
from app.services.tailor import apply_plan, prompt_version, rank_plan, request_plan
from app.services.tailoring import diff_resumes
from app.services.tailoring_choice import TailoringChoice

router = APIRouter(prefix="/api/resumes", tags=["tailoring"])


def _ask_model(
    method: str, choice: TailoringChoice, master: ResumeDocument, jd_text: str
) -> tuple[LLMProvider, TailorPlan] | None:
    """The chosen model's plan, or None when Stint is set to keyword ranking only."""
    provider = provider_from_settings(choice.settings())
    if provider is None:
        if method == "llm":
            raise ProviderUnavailable(
                "none",
                "Stint is set to rank bullets by keywords, without AI.",
                "Choose an AI model in Settings to get suggested wording.",
            )
        return None
    if method == "auto" and isinstance(provider, OllamaProvider) and not provider.is_reachable():
        raise ProviderUnavailable(
            provider.name,
            f"Ollama isn't running at {provider.base_url} with model {provider.model!r}, so",
            "bullets were ranked by job keywords instead.",
        )
    return provider, request_plan(provider, master, jd_text)


@router.post("/tailor", response_model=TailorProposal)
def tailor(body: TailorRequest, session: SessionDep, choice: TailoringDep) -> TailorProposal:
    """Propose a version for one job. The response is a diff to approve, never a write:
    the master is untouched and nothing is saved until you create a version from it."""
    master_row = get_or_404(session, MasterResume, body.master_id, "master resume")
    master = ResumeDocument.model_validate(master_row.structured_json)

    jd_text = (body.jd_text or "").strip()
    if not jd_text and body.job_application_id is not None:
        application = get_or_404(
            session, JobApplication, body.job_application_id, "job application"
        )
        jd_text = (application.archived_jd_markdown or "").strip()
    if not jd_text:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Tailoring needs a job description: paste one, or save it on the application.",
        )

    answer: tuple[LLMProvider, TailorPlan] | None = None
    fallback_reason: str | None = None
    if body.method != "keywords":
        try:
            answer = _ask_model(body.method, choice, master, jd_text)
        except ProviderUnavailable as exc:
            if body.method == "llm":
                raise
            fallback_reason = str(exc)

    provider, plan = answer or (None, rank_plan(master, jd_text))
    applied = apply_plan(master, plan)
    return TailorProposal(
        method="llm" if provider else "keywords",
        provider=provider.name if provider else "keywords",
        model=provider.model if provider else None,
        prompt_version=prompt_version() if provider else None,
        fallback_reason=fallback_reason,
        tailored_json=applied.tailored.model_dump(mode="json"),
        diff=diff_resumes(master, applied.tailored),
        edits=applied.edits,
        rejected=applied.rejected,
        ignored_ids=applied.ignored_ids,
        notes=applied.notes,
    )
