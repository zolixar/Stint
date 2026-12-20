"""POST /api/resumes/tailor: propose a tailored version for approval. Nothing is stored."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from app.api.deps import SessionDep, SettingsDep
from app.models import JobApplication, MasterResume
from app.schemas.resume import ResumeDocument
from app.schemas.tailor import TailorProposal, TailorRequest
from app.services.llm import OllamaProvider, ProviderUnavailable, provider_from_settings
from app.services.tailor import apply_plan, prompt_version, rank_plan, request_plan
from app.services.tailoring import diff_resumes

router = APIRouter(prefix="/api/resumes", tags=["tailoring"])


@router.post("/tailor", response_model=TailorProposal)
def tailor(body: TailorRequest, session: SessionDep, settings: SettingsDep) -> TailorProposal:
    """Propose a version for one job. The response is a diff to approve, never a write:
    the master is untouched and nothing is saved until you create a version from it."""
    master_row = session.get(MasterResume, body.master_id)
    if master_row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"master resume {body.master_id} not found")
    master = ResumeDocument.model_validate(master_row.structured_json)

    jd_text = (body.jd_text or "").strip() or None
    if not jd_text and body.job_application_id is not None:
        application = session.get(JobApplication, body.job_application_id)
        if application is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, f"job application {body.job_application_id} not found"
            )
        jd_text = (application.archived_jd_markdown or "").strip() or None
    if not jd_text:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Tailoring needs a job description: paste one, or save it on the application.",
        )

    provider = None
    fallback_reason: str | None = None
    if body.method != "keywords":
        try:
            provider = provider_from_settings(settings)
        except ProviderUnavailable as exc:
            if body.method == "llm":
                raise
            fallback_reason = str(exc)
        if provider is None and body.method == "llm":
            raise ProviderUnavailable(
                "none",
                "STINT_LLM_PROVIDER is set to keywords.",
                "Set it to ollama or openai to tailor with a model.",
            )
        if (
            body.method == "auto"
            and isinstance(provider, OllamaProvider)
            and not provider.is_reachable()
        ):
            fallback_reason = (
                f"Ollama isn't running at {provider.base_url} with model {provider.model!r}, so "
                "bullets were ranked by job keywords instead."
            )
            provider = None

    if provider is None:
        plan = rank_plan(master, jd_text)
        method, provider_name, model, version = "keywords", "keywords", None, None
    else:
        try:
            plan = request_plan(provider, master, jd_text)
            method, provider_name, model, version = (
                "llm",
                provider.name,
                provider.model,
                prompt_version(),
            )
        except ProviderUnavailable as exc:
            if body.method == "llm":
                raise
            fallback_reason = str(exc)
            plan = rank_plan(master, jd_text)
            method, provider_name, model, version = "keywords", "keywords", None, None

    applied = apply_plan(master, plan)
    return TailorProposal(
        method=method,
        provider=provider_name,
        model=model,
        prompt_version=version,
        fallback_reason=fallback_reason,
        tailored_json=applied.tailored.model_dump(mode="json"),
        diff=diff_resumes(master, applied.tailored),
        edits=applied.edits,
        rejected=applied.rejected,
        ignored_ids=applied.ignored_ids,
        notes=applied.notes,
    )
