import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { createVersion, deleteMaster } from "@/app/actions";
import { ActionForm, ConfirmDeleteForm, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { ResumeSheet } from "@/components/resume-sheet";
import { SaveCopy } from "@/components/save-copy";
import { api, getMaster, unwrap } from "@/lib/api/client";
import { describeDiff } from "@/lib/diff-text";
import { formatDate, formatTime } from "@/lib/format";
import { orNotFound, routeId, titleFrom } from "@/lib/page";

export function generateMetadata({ params }: PageProps<"/resumes/[id]">): Promise<Metadata> {
  return titleFrom(params, getMaster, (m) => m.name, "Your resume");
}

export default function ResumePage({ params }: PageProps<"/resumes/[id]">) {
  return (
    <div className="max-w-6xl">
      <Suspense fallback={<p className="text-sm text-ink-muted">Loading resume…</p>}>
        <ResumeView params={params} />
      </Suspense>
    </div>
  );
}

async function ResumeView({ params }: { params: Promise<{ id: string }> }) {
  const id = await routeId(params);
  const resume = await orNotFound(getMaster(id));
  const [versions, applications] = await Promise.all([
    unwrap(api.GET("/api/resumes/versions", { params: { query: { master_id: id } } })),
    unwrap(api.GET("/api/applications")),
  ]);
  const jobOf = new Map(applications.map((a) => [a.id, a]));

  return (
    <>
      <PageHeader
        back={{ href: "/resumes", label: "Resumes" }}
        title={resume.name}
        actions={
          <>
            <Link href={`/resumes/${id}/edit`} className="btn btn-primary">
              Edit resume
            </Link>
            <ActionForm action={createVersion} aria-label="PDF of the full resume">
              <input type="hidden" name="master_id" value={id} />
              <SubmitButton quiet pending="Building the PDF…">
                Make PDF
              </SubmitButton>
            </ActionForm>
            <SaveCopy name={resume.name} resume={resume.structured_json} />
          </>
        }
      >
        <p>
          Your full resume, edited <span className="tabular">{formatDate(resume.updated_at)}</span>. Versions you
          already made stay as they are when you change it.
        </p>
        <p className="mt-1 text-sm">The JSON file is this one resume, for adding it to Stint again.</p>
        {resume.sample && <span className="chip mt-2">Sample</span>}
      </PageHeader>

      {versions.length > 0 && (
        <p className="mt-5 xl:hidden">
          <a href="#versions" className="capsule tabular">
            Versions ({versions.length})
          </a>
        </p>
      )}

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="card min-w-0 p-3 sm:p-4">
          <div className="mat p-2 sm:p-5">
            <ResumeSheet resume={resume.structured_json} />
          </div>
        </div>

        <aside className="space-y-5">
          <section id="versions" aria-labelledby="versions-heading" className="card scroll-mt-6 p-5">
            <h2 id="versions-heading" className="title-section tabular">
              Versions ({versions.length})
            </h2>
            {versions.length > 0 ? (
              <ul className="mt-3 divide-y divide-hairline">
                {versions.map((v) => {
                  const job = v.job_application_id ? jobOf.get(v.job_application_id) : undefined;
                  return (
                    <li key={v.id} className="py-3 first:pt-0 last:pb-0">
                      <Link
                        href={`/versions/${v.id}`}
                        className="block text-sm break-words text-ink no-underline hover:underline"
                      >
                        <strong className="font-semibold">{job ? job.company : "Not for a job"}</strong>
                        {job && `, ${job.role}`}
                      </Link>
                      <p className="mt-0.5 text-xs text-ink-muted tabular">Made {formatTime(v.created_at)}</p>
                      <p className="mt-0.5 text-xs text-ink-muted">{describeDiff(v.diff_stats)}.</p>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-ink-muted">
                None yet.{" "}
                <Link href="/" className="link">
                  Open an application
                </Link>{" "}
                to make one for it.
              </p>
            )}
          </section>

          <section aria-label="Delete" className="card p-5">
            {versions.length === 0 ? (
              <ConfirmDeleteForm
                action={deleteMaster}
                hiddenName="master_id"
                hiddenValue={id}
                description="Deleting removes this resume for good."
                label="Delete resume"
                confirmLabel="Yes, delete it"
              />
            ) : (
              <p className="text-sm text-ink-muted">
                You can&apos;t delete this resume: it&apos;s where its versions come from.
              </p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
