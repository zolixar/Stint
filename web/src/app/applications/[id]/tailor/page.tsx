import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { SourcePicker } from "@/components/source-picker";
import { TailorDesk } from "@/components/tailor-desk";
import { api, getApplication, getBrief, unwrap } from "@/lib/api/client";
import type { Requirement, TailorProposal } from "@/lib/api/types";
import { parsePositiveInt } from "@/lib/format";
import { orNotFound, routeId, titleFrom } from "@/lib/page";

export function generateMetadata({
  params,
}: PageProps<"/applications/[id]/tailor">): Promise<Metadata> {
  return titleFrom(params, getApplication, (a) => `Tailor for ${a.company}`, "Tailor your resume");
}

export default function TailorPage({ params, searchParams }: PageProps<"/applications/[id]/tailor">) {
  return (
    <Suspense fallback={<p className="text-sm text-ink-muted">Matching your resume to the job…</p>}>
      <TailorView params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function TailorView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = await routeId(params);
  const sp = await searchParams;
  const application = await orNotFound(getApplication(id));
  const [masters, status] = await Promise.all([
    unwrap(api.GET("/api/master-resumes")),
    unwrap(api.GET("/api/system/tailoring")),
  ]);
  const back = { href: `/applications/${id}`, label: application.company };

  if (masters.length === 0 || !application.archived_jd_markdown) {
    const noResume = masters.length === 0;
    return (
      <>
        <PageHeader back={back} title="Tailor your resume">
          {noResume
            ? "Add your resume first. Stint makes the version for this job from it."
            : "Add the job description first. Stint matches your resume against it."}
        </PageHeader>
        <Link href={noResume ? "/resumes/new" : `${back.href}#description`} className="btn btn-primary mt-6">
          {noResume ? "Add your resume" : "Add the description"}
        </Link>
      </>
    );
  }

  const wanted = typeof sp.master === "string" ? parsePositiveInt(sp.master) : null;
  const master = masters.find((m) => m.id === wanted) ?? masters[0];

  async function propose(method: "llm" | "keywords") {
    "use server";
    return unwrap(
      api.POST("/api/resumes/tailor", {
        body: { master_id: master.id, job_application_id: id, jd_text: null, method },
      }),
    );
  }

  const [brief, ranked] = await Promise.all([unwrap(getBrief(id, master.id)), propose("keywords")]);

  // Asking a model can cost money and sends text away, so that only ever happens on a click.
  async function suggest(): Promise<{ proposal?: TailorProposal; failure?: string }> {
    "use server";
    try {
      return { proposal: await propose("llm") };
    } catch (err) {
      return { failure: err instanceof Error ? err.message : "The suggestions didn't arrive." };
    }
  }

  return (
    <>
      <PageHeader back={back} title={`Tailor your resume for ${application.company}`}>
        <p className="font-medium text-ink">{application.role}</p>
        <p className="mt-1 text-sm">
          Made from{" "}
          <Link href={`/resumes/${master.id}`} className="link">
            {master.name}
          </Link>
          {master.sample && " (sample)"}, which stays as it is. Check what changes, then save it as a version.
        </p>
      </PageHeader>

      {master.sample && !application.sample && (
        <p className="mt-4 max-w-prose text-sm text-ink">
          <strong className="font-semibold">This is the sample resume.</strong> A version made from it goes away when
          you remove the sample data, even for a job of your own.
        </p>
      )}

      {masters.length > 1 && (
        <SourcePicker
          current={master.id}
          resumes={masters.map(({ id, name, sample }) => ({ id, name: sample ? `${name} (sample)` : name }))}
        />
      )}

      <TailorDesk
        key={`${master.id}-${master.updated_at}`}
        ranked={ranked}
        status={status}
        suggest={suggest}
        masterId={master.id}
        applicationId={id}
        haveKeywords={brief.requirements.filter((r) => r.coverage !== "missing").map((r) => r.keyword)}
        asked={<Asked requirements={brief.requirements} masterId={master.id} />}
      />
    </>
  );
}

/** What the job asks for, against the full resume. */
function Asked({ requirements, masterId }: { requirements: Requirement[]; masterId: number }) {
  const have = requirements.filter((r) => r.coverage !== "missing").map((r) => r.keyword);
  const missing = requirements.filter((r) => r.coverage === "missing").map((r) => r.keyword);
  return (
    <section aria-labelledby="asked" className="card p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="asked" className="title-card">
          What the job asks for
        </h2>
        {requirements.length > 0 && (
          <span className="chip">
            {have.length} / {requirements.length}
          </span>
        )}
      </div>
      {requirements.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">
          No matching terms found. Review the job description or use your full resume.
        </p>
      ) : (
        <>
          <p className="mt-1.5 text-sm text-ink-muted">
            Stint found {have.length || "none"} of these {requirements.length} terms in your resume. That says what to
            put first, not whether you qualify.
          </p>
          <div className="mt-3 space-y-2 text-sm">
            {have.length > 0 && <Terms label={`In your resume (${have.length})`} words={have} />}
            {missing.length > 0 && (
              <Terms label={`Not in your resume (${missing.length})`} words={missing} className="chip-missing" open />
            )}
          </div>
        </>
      )}
      {missing.length > 0 && (
        <p className="mt-4 text-xs text-ink-muted">
          Done one of these for real?{" "}
          <Link href={`/resumes/${masterId}/edit`} className="link">
            Add it to your resume
          </Link>{" "}
          first.
        </p>
      )}
    </section>
  );
}

function Terms({
  label,
  words,
  className = "",
  open = false,
}: {
  label: string;
  words: string[];
  className?: string;
  open?: boolean;
}) {
  return (
    <details open={open}>
      <summary className="w-fit cursor-pointer font-medium text-ink tabular">{label}</summary>
      <ul className="mt-2 mb-1 flex flex-wrap gap-1.5">
        {words.map((word) => (
          <li key={word} className={`chip ${className}`}>
            {word}
          </li>
        ))}
      </ul>
    </details>
  );
}
