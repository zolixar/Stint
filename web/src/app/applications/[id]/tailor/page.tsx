import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { TailorDesk } from "@/components/tailor-desk";
import { ApiError, api, unwrap } from "@/lib/api/client";
import type { Application, TailorProposal } from "@/lib/api/types";
import { parsePositiveInt } from "@/lib/format";

export async function generateMetadata({
  params,
}: PageProps<"/applications/[id]/tailor">): Promise<Metadata> {
  const id = parsePositiveInt((await params).id);
  if (id === null) return { title: "Tailor a version" };
  try {
    const app = await unwrap(
      api.GET("/api/applications/{application_id}", { params: { path: { application_id: id } } }),
    );
    return { title: `Tailor for ${app.company}` };
  } catch {
    return { title: "Tailor a version" };
  }
}

const METHODS = [
  { key: "auto", label: "Best available" },
  { key: "llm", label: "Local model" },
  { key: "keywords", label: "Keyword ranking" },
] as const;
type Method = (typeof METHODS)[number]["key"];

export default function TailorPage({ params, searchParams }: PageProps<"/applications/[id]/tailor">) {
  return (
    <div className="mx-auto max-w-7xl">
      <Suspense fallback={<p className="text-graphite">Preparing a proposal…</p>}>
        <TailorView params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function tailorHref(appId: number, method: Method, masterId: number, defaultMasterId: number): string {
  const q = new URLSearchParams();
  if (method !== "auto") q.set("method", method);
  if (masterId !== defaultMasterId) q.set("master", String(masterId));
  const query = q.toString();
  return query ? `/applications/${appId}/tailor?${query}` : `/applications/${appId}/tailor`;
}

async function TailorView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const id = parsePositiveInt((await params).id);
  if (id === null) notFound();
  const sp = await searchParams;
  const rawMethod = sp.method;
  const method: Method = METHODS.some((m) => m.key === rawMethod) ? (rawMethod as Method) : "auto";

  let application: Application;
  try {
    application = await unwrap(
      api.GET("/api/applications/{application_id}", { params: { path: { application_id: id } } }),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const masters = await unwrap(api.GET("/api/master-resumes"));

  const back = (
    <p className="text-sm">
      <Link href={`/applications/${id}`} className="text-graphite">
        {application.company}
      </Link>
    </p>
  );
  if (masters.length === 0 || !application.archived_jd_markdown) {
    return (
      <>
        {back}
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight">Tailor a version</h1>
        <p className="mt-4 max-w-prose text-graphite">
          {masters.length === 0
            ? "Add a master resume first; versions are cut from it."
            : "Save the job description on the application first; tailoring works from it."}
        </p>
      </>
    );
  }

  const rawMaster = typeof sp.master === "string" ? parsePositiveInt(sp.master) : null;
  const selectedMaster = masters.find((m) => m.id === rawMaster) ?? masters[0];
  const masterId = selectedMaster.id;

  let proposal: TailorProposal | null = null;
  let failure: string | null = null;
  try {
    proposal = await unwrap(
      api.POST("/api/resumes/tailor", {
        body: { master_id: masterId, job_application_id: id, jd_text: null, method },
      }),
    );
  } catch (err) {
    failure = err instanceof Error ? err.message : "Tailoring failed.";
  }

  return (
    <>
      {back}
      <header className="mt-2">
        <h1 className="font-serif text-3xl font-semibold tracking-tight">
          Tailor for {application.company}
        </h1>
        <p className="mt-1 max-w-prose text-graphite">
          Proposals only choose, reorder and lightly reword lines from your master resume. Nothing
          is saved, and the master never changes, until you save a version below.
        </p>
      </header>

      <div className="mt-6 flex flex-wrap items-center gap-6">
        <nav aria-label="Tailoring method" className="flex flex-wrap gap-2 text-sm">
          {METHODS.map((m) => (
            <Link
              key={m.key}
              href={tailorHref(id, m.key, masterId, masters[0].id)}
              aria-current={method === m.key ? "page" : undefined}
              className={`rounded-[3px] border px-2.5 py-1 no-underline ${
                method === m.key ? "border-ink bg-ink text-paper" : "border-rule text-ink hover:border-graphite"
              }`}
            >
              {m.label}
            </Link>
          ))}
        </nav>

        {masters.length > 1 && (
          <nav aria-label="Master resume" className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-graphite">Master:</span>
            {masters.map((m) => (
              <Link
                key={m.id}
                href={tailorHref(id, method, m.id, masters[0].id)}
                aria-current={masterId === m.id ? "page" : undefined}
                className={`rounded-[3px] border px-2.5 py-1 no-underline ${
                  masterId === m.id ? "border-ink bg-wash font-medium text-ink" : "border-rule text-graphite hover:text-ink"
                }`}
              >
                {m.name}
              </Link>
            ))}
          </nav>
        )}
      </div>

      {failure && (
        <p role="alert" className="mt-6 max-w-3xl border-l-2 border-red-pencil bg-red-wash px-3 py-2 text-sm text-red-pencil">
          {failure}
        </p>
      )}

      {proposal && (
        <TailorDesk
          key={`${masterId}-${method}-${proposal.method}-${proposal.edits.length}`}
          proposal={proposal}
          masterId={masterId}
          applicationId={id}
          company={application.company}
        />
      )}
    </>
  );
}
