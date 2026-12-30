import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";

import { compileVersion, runAtsTest } from "@/app/actions";
import { AtsInspector } from "@/components/ats-inspector";
import { AreaField } from "@/components/fields";
import { ActionForm, FormError, SubmitButton } from "@/components/forms";
import { MarkApplied } from "@/components/next-step-panel";
import { PageHeader } from "@/components/page-header";
import { ProofDiff } from "@/components/proof-diff";
import { api, getApplication, getMaster, unwrap } from "@/lib/api/client";
import { CLOSED_STATUSES, type Application, type ATSReport, type Version } from "@/lib/api/types";
import { BUILD_PROBLEM } from "@/lib/build-problem";
import { SAME_AS_MASTER, describeDiff } from "@/lib/diff-text";
import { formatDate, plural, shortSha } from "@/lib/format";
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
          built ? (
            <>
              <a href={pdf} className="btn no-underline" download>
                Download PDF
              </a>
              {application && <Applied application={application} />}
            </>
          ) : (
            <BuildPdf versionId={id} />
          )
        }
      >
        <p>
          {application && `${application.role}. `}
          Made on {formatDate(version.created_at)} from{" "}
          <Link href={`/resumes/${version.master_id}`} className="font-medium text-blue-pencil hover:underline">
            {master?.name ?? "your resume"}
          </Link>
          . {describeDiff(version.diff_stats)}.
        </p>
        <Verdict version={version} report={report} />
      </PageHeader>

      <nav aria-label="Version views" className="mt-7">
        <div className="seg-track">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={t.key === "pdf" ? `/versions/${id}` : `/versions/${id}?tab=${t.key}`}
              aria-current={tab === t.key ? "page" : undefined}
              className="seg-item"
            >
              {t.label}
            </Link>
          ))}
        </div>
      </nav>

      <div className="mt-6">
        {tab === "pdf" &&
          (built ? (
            <div className="card-glass p-4 sm:p-5">
              <div className="showcase-well overflow-hidden p-2">
                <iframe
                  key={version.pdf_sha256}
                  src={`${pdf}#view=FitH`}
                  title="Your resume as a PDF"
                  className="h-[78vh] w-full rounded-[14px] bg-white"
                />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 px-1 text-sm">
                <a href={pdf} target="_blank" rel="noreferrer" className="font-medium text-blue-pencil hover:underline">
                  Open PDF in a new tab ↗
                </a>
                <BuildPdf versionId={id} again />
              </div>
            </div>
          ) : (
            <NotBuilt />
          ))}

        {tab === "changes" &&
          (!diff ? (
            <div className="card-glass p-6">
              <p className="text-ink-muted">The changes weren&apos;t recorded for this version.</p>
            </div>
          ) : describeDiff(diff.stats) === SAME_AS_MASTER ? (
            <div className="card-glass p-6">
              <p className="text-ink-muted">Nothing: this is your full resume as it was that day.</p>
            </div>
          ) : (
            <ProofDiff diff={diff} />
          ))}

        {tab === "ats" && (
          <>
            {report ? (
              <AtsInspector report={report} />
            ) : (
              <div className="card-glass p-6">
                <p className="text-ink-muted">
                  {built ? "This PDF hasn't been checked yet." : "Build the PDF first. Stint checks it right after."}
                </p>
              </div>
            )}
            {built && (
              <details className="card-glass mt-6 p-6" open={!report}>
                <summary className="cursor-pointer font-display text-sm font-semibold text-blue-pencil">
                  {report ? "Check it again, or against another job" : "Check this PDF"}
                </summary>
                <ActionForm action={runAtsTest} className="mt-4 max-w-2xl space-y-3" aria-label="ATS check">
                  <input type="hidden" name="version_id" value={id} />
                  <AreaField
                    label="Job description"
                    optional
                    name="jd_text"
                    rows={6}
                    hint={
                      application?.archived_jd_markdown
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

/** Mark the job as applied, and once you did, what comes after that. */
function Applied({ application: a }: { application: Application }) {
  if (a.status === "Saved") return <MarkApplied applicationId={a.id} />;
  if (CLOSED_STATUSES.has(a.status)) return null;
  return (
    <p role="status" aria-live="polite" className="pill py-2 text-xs">
      <span className="text-ink">
        {a.applied_at ? `Applied on ${formatDate(a.applied_at)}.` : "Applied."}
      </span>{" "}
      <Link href={`/applications/${a.id}#follow-up`} className="font-semibold text-blue-pencil hover:underline">
        {a.next_follow_up_at ? `Follow up on ${formatDate(a.next_follow_up_at)}` : "Set a reminder"}
      </Link>
    </p>
  );
}

/** Why there is no PDF: what just went wrong, or else what would go wrong. */
async function NotBuilt() {
  const [problem, tools] = await Promise.all([
    cookies().then((all) => all.get(BUILD_PROBLEM)?.value),
    unwrap(api.GET("/api/system/tools")).catch(() => []),
  ]);
  const typst = tools.find((t) => t.name === "typst");
  return (
    <div className="card-glass p-6">
      <p className="text-ink-muted">
        The PDF isn&apos;t built yet. Your version is saved, so you can build it at any time.
      </p>
      {typst && !typst.available ? (
        <p className="mt-3 rounded-[14px] border border-[rgba(255,69,58,0.28)] bg-red-wash px-4 py-3 text-sm text-red-pencil">
          It needs a free tool called Typst, which isn&apos;t installed.{" "}
          <Link href="/settings#tools" className="font-semibold text-blue-pencil hover:underline">
            How to install it
          </Link>
        </p>
      ) : (
        problem && <FormError>{problem}</FormError>
      )}
    </div>
  );
}

/** One line on whether this can go out as it is. */
function Verdict({ version, report }: { version: Version; report: ATSReport | null }) {
  if (!version.pdf_sha256 || !report) return null;
  const check = (label: string) => (
    <Link href={`/versions/${version.id}?tab=ats`} className="font-semibold text-blue-pencil hover:underline">
      {label}
    </Link>
  );
  return report.passed ? (
    <p className="mt-2.5 flex flex-wrap items-center gap-2 text-sm text-ink">
      <span className="pill pill-green">Ready to send · {plural(report.page_count, "page")}</span>
      <span className="text-ink-muted">Software can read all of it. {check("See the check")}</span>
    </p>
  ) : (
    <p className="mt-2.5 flex flex-wrap items-center gap-2 text-sm text-red-pencil">
      <span className="pill pill-red">ATS warnings</span>
      <span>Software may misread this PDF. {check("See what goes wrong")}</span>
    </p>
  );
}

function BuildPdf({ versionId, again = false }: { versionId: number; again?: boolean }) {
  return (
    <ActionForm action={compileVersion} aria-label="Build the PDF" className="max-w-md">
      <input type="hidden" name="version_id" value={versionId} />
      <SubmitButton quiet={again} pending="Building the PDF…">
        {again ? "Build it again" : "Build the PDF"}
      </SubmitButton>
    </ActionForm>
  );
}
