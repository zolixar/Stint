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
      <Suspense fallback={<p className="text-graphite">Loading version…</p>}>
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
          <Link href={`/resumes/${version.master_id}`} className="text-blue-pencil">
            {master?.name ?? "your resume"}
          </Link>
          . {describeDiff(version.diff_stats)}.
        </p>
        <Verdict version={version} report={report} />
      </PageHeader>

      <nav aria-label="Version views" className="mt-8 flex gap-6 border-b border-rule">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.key === "pdf" ? `/versions/${id}` : `/versions/${id}?tab=${t.key}`}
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
        {tab === "pdf" &&
          (built ? (
            <>
              <iframe
                key={version.pdf_sha256}
                src={`${pdf}#view=FitH`}
                title="Your resume as a PDF"
                className="h-[80vh] w-full border border-rule bg-sheet"
              />
              <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-2 text-sm">
                <a href={pdf} target="_blank" rel="noreferrer" className="text-blue-pencil">
                  Open it in a new tab
                </a>
                <BuildPdf versionId={id} again />
              </div>
            </>
          ) : (
            <NotBuilt />
          ))}

        {tab === "changes" &&
          (!diff ? (
            <p className="text-graphite">The changes weren&apos;t recorded for this version.</p>
          ) : describeDiff(diff.stats) === SAME_AS_MASTER ? (
            <p className="text-graphite">Nothing: this is your full resume as it was that day.</p>
          ) : (
            <ProofDiff diff={diff} />
          ))}

        {tab === "ats" && (
          <>
            {report ? (
              <AtsInspector report={report} />
            ) : (
              <p className="text-graphite">
                {built ? "This PDF hasn't been checked yet." : "Build the PDF first. Stint checks it right after."}
              </p>
            )}
            {built && (
              <details className="mt-10 border-t border-rule pt-6" open={!report}>
                <summary className="cursor-pointer text-blue-pencil">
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
    <p className="py-1.5 text-sm text-graphite">
      {a.applied_at ? `Applied on ${formatDate(a.applied_at)}.` : "Applied."}{" "}
      <Link href={`/applications/${a.id}#follow-up`} className="text-blue-pencil">
        {a.next_follow_up_at ? `Follow up on ${formatDate(a.next_follow_up_at)}` : "Set a reminder to follow up"}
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
    <>
      <p className="text-graphite">
        The PDF isn&apos;t built yet. Your version is saved, so you can build it at any time.
      </p>
      {typst && !typst.available ? (
        <p className="mt-3 border-l-2 border-red-pencil pl-3 text-red-pencil">
          It needs a free tool called Typst, which isn&apos;t installed.{" "}
          <Link href="/settings#tools" className="text-blue-pencil">
            How to install it
          </Link>
        </p>
      ) : (
        problem && <FormError>{problem}</FormError>
      )}
    </>
  );
}

/** One line on whether this can go out as it is. */
function Verdict({ version, report }: { version: Version; report: ATSReport | null }) {
  if (!version.pdf_sha256 || !report) return null;
  const check = (label: string) => (
    <Link href={`/versions/${version.id}?tab=ats`} className="text-blue-pencil">
      {label}
    </Link>
  );
  return report.passed ? (
    <p className="mt-1 text-ink">
      Ready to send: {plural(report.page_count, "page")}, and software can read all of it.{" "}
      {check("See the check")}
    </p>
  ) : (
    <p className="mt-1 text-red-pencil">
      Software may misread this PDF. {check("See what goes wrong")}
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
