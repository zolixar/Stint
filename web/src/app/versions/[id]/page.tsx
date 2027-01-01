import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { runAtsTest } from "@/app/actions";
import { AtsInspector } from "@/components/ats-inspector";
import { AreaField } from "@/components/fields";
import { ActionForm, SubmitButton } from "@/components/forms";
import { MarkApplied } from "@/components/next-step-panel";
import { PageHeader } from "@/components/page-header";
import { Proof } from "@/components/proof";
import { BuildPdf, VersionStatus } from "@/components/version-status";
import { api, getApplication, getMaster } from "@/lib/api/client";
import { CLOSED_STATUSES, STATUS_LABEL, type Application } from "@/lib/api/types";
import { SAME_AS_MASTER, describeDiff } from "@/lib/diff-text";
import { formatDate, formatTime, shortSha } from "@/lib/format";
import { orNotFound, orNull, routeId } from "@/lib/page";

export const metadata: Metadata = { title: "Resume version" };

const TABS = [
  { key: "pdf", label: "PDF" },
  { key: "changes", label: "What changed" },
  { key: "ats", label: "ATS check" },
] as const;
type Tab = (typeof TABS)[number]["key"];

export default function VersionPage({ params, searchParams }: PageProps<"/versions/[id]">) {
  return (
    <div className="max-w-7xl">
      <Suspense fallback={<p className="text-sm text-ink-muted">Loading version…</p>}>
        <VersionView params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function VersionView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = await routeId(params);
  const wanted = (await searchParams).tab;
  const tab: Tab = TABS.find((t) => t.key === wanted)?.key ?? "pdf";
  const path = { version_id: id };
  const version = await orNotFound(api.GET("/api/resumes/versions/{version_id}", { params: { path } }));

  const [application, master, diff, report] = await Promise.all([
    version.job_application_id ? orNull(getApplication(version.job_application_id)) : null,
    orNull(getMaster(version.master_id)),
    orNull(api.GET("/api/resumes/versions/{version_id}/diff", { params: { path } })),
    version.has_ats_report
      ? orNull(api.GET("/api/resumes/{version_id}/ats-report", { params: { path } }))
      : null,
  ]);
  const built = Boolean(version.pdf_sha256);
  const pdf = `/backend/resumes/${id}/pdf${built ? `?v=${shortSha(version.pdf_sha256)}` : ""}`;
  const savedJd = Boolean(application?.archived_jd_markdown);
  const pasted = report?.engines.some((e) => e.keyword_coverage?.jd_source === "request");

  return (
    <>
      <PageHeader
        back={
          application
            ? { href: `/applications/${application.id}`, label: application.company }
            : { href: `/resumes/${version.master_id}`, label: master?.name ?? "Your resume" }
        }
        title={application ? `Your resume for ${application.company}` : "A version of your resume"}
        actions={
          built && (
            <a href={pdf} className="btn btn-primary" download>
              Download PDF
            </a>
          )
        }
      >
        {application && <p className="font-medium text-ink">{application.role}</p>}
        <p className="mt-1 text-sm tabular">
          Made {formatTime(version.created_at)} from{" "}
          <Link href={`/resumes/${version.master_id}`} className="link">
            {master?.name ?? "your resume"}
          </Link>
          {master?.sample && " (sample)"}.
        </p>
      </PageHeader>

      <div className="mt-5 flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <VersionStatus version={version} report={report} />
        {application && <Applied application={application} />}
      </div>

      <nav aria-label="Version views" className="mt-6">
        <div className="segmented">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={t.key === "pdf" ? `/versions/${id}` : `/versions/${id}?tab=${t.key}`}
              aria-current={tab === t.key ? "page" : undefined}
            >
              {t.label}
            </Link>
          ))}
        </div>
      </nav>

      <div className="mt-5">
        {tab === "pdf" &&
          (built ? (
            <div className="card p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3 px-1 text-sm">
                <a href={pdf} target="_blank" rel="noreferrer" className="link">
                  Open PDF in a new tab ↗
                </a>
                <BuildPdf versionId={id} label="Build it again" quiet />
              </div>
              <div className="mat overflow-hidden p-2">
                <iframe
                  key={version.pdf_sha256}
                  src={`${pdf}#view=FitH`}
                  title="Your resume as a PDF"
                  className="h-[78vh] w-full rounded-[6px] bg-page"
                />
              </div>
            </div>
          ) : (
            <div className="card p-6">
              <p className="text-ink-muted">There is no PDF yet. What changed is already here to check.</p>
            </div>
          ))}

        {tab === "changes" &&
          (!diff ? (
            <div className="card p-6">
              <p className="text-ink-muted">The changes weren&apos;t recorded for this version.</p>
            </div>
          ) : describeDiff(diff.stats) === SAME_AS_MASTER ? (
            <div className="card p-6">
              <p className="text-ink-muted">Nothing: this is your full resume as it was that day.</p>
            </div>
          ) : (
            <>
              <p className="mb-4 max-w-prose text-sm text-ink-muted tabular">{describeDiff(diff.stats)}.</p>
              <Proof diff={diff} />
            </>
          ))}

        {tab === "ats" && (
          <>
            {report ? (
              <AtsInspector report={report} />
            ) : (
              <div className="card p-6">
                <p className="text-ink-muted">
                  {built ? "This PDF hasn't been checked yet." : "Build the PDF first. Stint checks it right after."}
                </p>
              </div>
            )}
            {built && (
              <details className="card mt-6 p-6" open={!report}>
                <summary className="cursor-pointer text-sm font-semibold">
                  {report ? "Check it against another description" : "Check this PDF"}
                </summary>
                {report && (
                  <p className="mt-3 max-w-prose text-sm text-ink-muted">
                    Checking another description replaces this version&apos;s last report. Your resume and the saved
                    listing stay as they are.
                  </p>
                )}
                {report && pasted && savedJd && (
                  <ActionForm action={runAtsTest} className="mt-4" aria-label="Check the saved listing">
                    <input type="hidden" name="version_id" value={id} />
                    <SubmitButton quiet pending="Checking…">
                      Check saved listing again
                    </SubmitButton>
                  </ActionForm>
                )}
                <ActionForm action={runAtsTest} className="mt-4 max-w-2xl space-y-3" aria-label="ATS check">
                  <input type="hidden" name="version_id" value={id} />
                  <AreaField
                    label="Job description"
                    optional
                    name="jd_text"
                    rows={6}
                    hint={
                      application && savedJd
                        ? `Leave this empty to use the one you saved for ${application.company}.`
                        : "Without one, Stint still checks the text, its order, the fonts and your contact details."
                    }
                  />
                  <SubmitButton quiet pending="Checking…">
                    Check the PDF
                  </SubmitButton>
                </ActionForm>
              </details>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** What is known about the application itself. Which file was sent isn't, so this never says it. */
function Applied({ application: a }: { application: Application }) {
  if (a.status === "Saved") return <MarkApplied applicationId={a.id} />;
  const followUp = !CLOSED_STATUSES.has(a.status);
  return (
    <p role="status" aria-live="polite" className="text-sm text-ink-muted tabular">
      {a.applied_at
        ? `Application marked applied on ${formatDate(a.applied_at)}.`
        : `Application marked ${STATUS_LABEL[a.status].toLowerCase()}.`}{" "}
      {followUp && (
        <Link href={`/applications/${a.id}#follow-up`} className="link">
          {a.next_follow_up_at ? `Follow up on ${formatDate(a.next_follow_up_at)}` : "Set a reminder"}
        </Link>
      )}
    </p>
  );
}
