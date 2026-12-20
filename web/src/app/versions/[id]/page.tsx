import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { compileVersion, runAtsTest } from "@/app/actions";
import { AtsInspector } from "@/components/ats-inspector";
import { ActionForm, SubmitButton } from "@/components/forms";
import { ProofDiff } from "@/components/proof-diff";
import { ApiError, api, unwrap } from "@/lib/api/client";
import type { ATSReport, Application, Master, ResumeDiff, Version } from "@/lib/api/types";
import { describeDiff } from "@/lib/diff-text";
import { formatDate, parsePositiveInt, shortSha } from "@/lib/format";

export async function generateMetadata({
  params,
}: PageProps<"/versions/[id]">): Promise<Metadata> {
  const id = parsePositiveInt((await params).id);
  if (id === null) return { title: "Resume version" };
  return { title: `Version ${id}` };
}

const TABS = [
  { key: "changes", label: "Changes" },
  { key: "pdf", label: "PDF" },
  { key: "ats", label: "ATS test" },
] as const;
type Tab = (typeof TABS)[number]["key"];

export default function VersionPage({ params, searchParams }: PageProps<"/versions/[id]">) {
  return (
    <div className="mx-auto max-w-7xl">
      <Suspense fallback={<p className="text-graphite">Loading version…</p>}>
        <VersionView params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function load<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

async function VersionView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const id = parsePositiveInt((await params).id);
  const rawTab = (await searchParams).tab;
  const tab: Tab = TABS.some((t) => t.key === rawTab) ? (rawTab as Tab) : "changes";
  if (id === null) notFound();

  const version: Version | null = await load(
    unwrap(api.GET("/api/resumes/versions/{version_id}", { params: { path: { version_id: id } } })),
  );
  if (!version) notFound();

  const [application, master, diff, report]: [
    Application | null,
    Master | null,
    ResumeDiff | null,
    ATSReport | null,
  ] = await Promise.all([
    version.job_application_id
      ? load(
          unwrap(
            api.GET("/api/applications/{application_id}", {
              params: { path: { application_id: version.job_application_id } },
            }),
          ),
        )
      : Promise.resolve(null),
    load(
      unwrap(
        api.GET("/api/master-resumes/{master_id}", {
          params: { path: { master_id: version.master_id } },
        }),
      ),
    ),
    tab === "changes"
      ? load(unwrap(api.GET("/api/resumes/versions/{version_id}/diff", { params: { path: { version_id: id } } })))
      : Promise.resolve(null),
    tab === "ats" && version.has_ats_report
      ? load(unwrap(api.GET("/api/resumes/{version_id}/ats-report", { params: { path: { version_id: id } } })))
      : Promise.resolve(null),
  ]);
  const now = new Date();
  const compiled = Boolean(version.pdf_sha256);
  const pdfQuery = version.pdf_sha256 ? `?v=${shortSha(version.pdf_sha256)}` : "";

  return (
    <>
      <p className="text-sm">
        {application ? (
          <Link href={`/applications/${application.id}`} className="text-graphite">
            {application.company}
          </Link>
        ) : (
          <Link href={`/resumes/${version.master_id}`} className="text-graphite">
            {master?.name ?? "Master resume"}
          </Link>
        )}
      </p>

      <header className="mt-2 flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <h1 className="font-serif text-3xl font-semibold tracking-tight">
            Version {version.id}
            {application && <span className="font-normal"> for {application.company}</span>}
          </h1>
          <p className="mt-1 max-w-3xl text-graphite">
            {application ? `${application.role}. ` : ""}
            Cut from{" "}
            <Link href={`/resumes/${version.master_id}`} className="text-blue-pencil">
              {master?.name ?? `master ${version.master_id}`}
            </Link>{" "}
            on {formatDate(version.created_at, now)}. {describeDiff(version.diff_stats, diff)}.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-start gap-2">
          {compiled && (
            <a
              href={`/backend/resumes/${version.id}/pdf${pdfQuery}`}
              className="btn-quiet no-underline"
              download
            >
              Download PDF
            </a>
          )}
          <ActionForm action={compileVersion} className="max-w-md">
            <input type="hidden" name="version_id" value={version.id} />
            <SubmitButton quiet={compiled} pending="Compiling…">
              {compiled ? "Recompile" : "Compile PDF"}
            </SubmitButton>
          </ActionForm>
        </div>
      </header>

      <nav aria-label="Version views" className="mt-8 flex gap-6 border-b border-rule">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.key === "changes" ? `/versions/${id}` : `/versions/${id}?tab=${t.key}`}
            aria-current={tab === t.key ? "page" : undefined}
            className={`-mb-px border-b-2 pb-2 no-underline ${
              tab === t.key ? "border-ink font-semibold text-ink" : "border-transparent text-graphite hover:text-ink"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      <div className="mt-6">
        {tab === "changes" &&
          (diff ? (
            isIdentical(diff) ? (
              <p className="text-graphite">
                This version is identical to the master. Tailored versions show each cut, edit and
                move here, line by line.
              </p>
            ) : (
              <ProofDiff diff={diff} />
            )
          ) : (
            <p className="text-graphite">No diff was recorded for this version.</p>
          ))}

        {tab === "pdf" &&
          (compiled ? (
            <div>
              <p className="mb-3 text-sm text-graphite">
                Compiled with Typst. Fingerprint {shortSha(version.pdf_sha256)}: recompiling the same
                version gives the same file.{" "}
                <a
                  href={`/backend/resumes/${version.id}/pdf${pdfQuery}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-pencil"
                >
                  Open in a new tab
                </a>
                {!version.has_ats_report && (
                  <>
                    {" · "}
                    <Link href={`/versions/${version.id}?tab=ats`} className="text-blue-pencil">
                      Run ATS test
                    </Link>
                  </>
                )}
              </p>
              <iframe
                key={version.pdf_sha256}
                src={`/backend/resumes/${version.id}/pdf${pdfQuery}#view=FitH`}
                title={`Compiled PDF of version ${version.id}`}
                className="h-[80vh] w-full border border-rule bg-sheet"
              />
            </div>
          ) : (
            <p className="text-graphite">Not compiled yet. Use Compile PDF above.</p>
          ))}

        {tab === "ats" && (
          <div className="grid gap-10 xl:grid-cols-[1fr_20rem]">
            <div className="min-w-0 xl:order-1">
              {report ? (
                <AtsInspector report={report} />
              ) : (
                <p className="text-graphite">
                  {compiled
                    ? "Not tested yet. Run the test to see what PDF text extractors read."
                    : "Compile the PDF first, then run the test."}
                </p>
              )}
            </div>
            <ActionForm action={runAtsTest} className="space-y-3 xl:order-2" aria-label="Run ATS test">
              <input type="hidden" name="version_id" value={version.id} />
              <label className="label" htmlFor="jd_text">
                Job description to check against
              </label>
              <textarea
                id="jd_text"
                name="jd_text"
                rows={8}
                disabled={!compiled}
                className="field font-mono text-xs disabled:opacity-60"
                aria-describedby="jd-hint"
              />
              <p id="jd-hint" className="text-sm text-graphite">
                {!compiled
                  ? "Compile the PDF first to enable ATS verification."
                  : application?.archived_jd_markdown
                    ? `Leave empty to use the description saved for ${application.company}.`
                    : "Optional. Without one, the test still checks the text, order, fonts and contact details."}
              </p>
              <SubmitButton pending="Testing…" disabled={!compiled}>
                {report ? "Run the test again" : "Run ATS test"}
              </SubmitButton>
            </ActionForm>
          </div>
        )}
      </div>
    </>
  );
}

function isIdentical(diff: ResumeDiff): boolean {
  const s = diff.stats;
  return !(
    s.bullets_edited ||
    s.bullets_moved ||
    s.bullets_removed ||
    s.entries_moved ||
    s.entries_removed ||
    diff.basics.some((f) => f.status !== "unchanged") ||
    diff.profiles.some((p) => p.status === "removed" || p.moved) ||
    diff.entries.some((e) => e.items.some((i) => i.status === "removed" || i.moved))
  );
}
