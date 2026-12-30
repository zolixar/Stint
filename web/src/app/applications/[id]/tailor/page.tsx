import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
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
        <Link href={noResume ? "/resumes/new" : `${back.href}#description`} className="btn mt-6 no-underline">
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
        Check what changes, then save it as a version for this job. Your full resume stays as it is.
      </PageHeader>

      {masters.length > 1 && (
        <nav aria-label="Resume to use" className="mt-6 flex flex-wrap items-center gap-3 text-sm">
          <span className="group-label">Made from</span>
          <div className="seg-track">
            {masters.map((m) => (
              <Link
                key={m.id}
                prefetch={false}
                href={`/applications/${id}/tailor?master=${m.id}`}
                aria-current={master.id === m.id ? "page" : undefined}
                className="seg-item"
              >
                {m.name}
              </Link>
            ))}
          </div>
        </nav>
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
    <section aria-labelledby="asked" className="card-glass p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="asked" className="title-card">
          What the job asks for
        </h2>
        {requirements.length > 0 && (
          <span className="pill pill-green tabular">
            {have.length} / {requirements.length}
          </span>
        )}
      </div>
      {requirements.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">
          Stint looks for technical terms and for the skills in your resume, and found none in this
          description. It can&apos;t tell what to put first.
        </p>
      ) : (
        <dl className="mt-4 space-y-4">
          {have.length > 0 && (
            <div>
              <dt className="group-label mb-2">In your resume</dt>
              <dd className="flex flex-wrap gap-1.5">
                {have.map((kw) => (
                  <span key={kw} className="pill pill-green">
                    {kw}
                  </span>
                ))}
              </dd>
            </div>
          )}
          {missing.length > 0 && (
            <div>
              <dt className="group-label mb-2">Not in your resume</dt>
              <dd className="flex flex-wrap gap-1.5">
                {missing.map((kw) => (
                  <span key={kw} className="pill pill-red">
                    {kw}
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
      )}
      {missing.length > 0 && (
        <p className="mt-4 text-xs text-ink-muted">
          Done one of these for real?{" "}
          <Link href={`/resumes/${masterId}/edit`} className="font-medium text-blue-pencil hover:underline">
            Add it to your resume
          </Link>{" "}
          first.
        </p>
      )}
    </section>
  );
}
