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
import { formatDate } from "@/lib/format";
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
  const companyOf = new Map(applications.map((a) => [a.id, a.company]));

  return (
    <>
      <PageHeader
        back={{ href: "/resumes", label: "Resumes" }}
        title={resume.name}
        actions={
          <Link href={`/resumes/${id}/edit`} className="btn no-underline">
            Edit resume
          </Link>
        }
      >
        Your full resume, edited {formatDate(resume.updated_at)}. Versions you already made stay as they are
        when you change it.
      </PageHeader>

      <div className="mt-8 grid items-start gap-8 xl:grid-cols-[1fr_19rem]">
        <div className="card-glass p-4 sm:p-5">
          <div className="showcase-well p-3 sm:p-5">
            <ResumeSheet resume={resume.structured_json} />
          </div>
        </div>

        <aside className="space-y-5">
          <section aria-labelledby="versions-heading" className="card-glass p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="versions-heading" className="heading-card">
                Versions made from it
              </h2>
              <span className="pill tabular">{versions.length}</span>
            </div>
            {versions.length > 0 ? (
              <ul className="mt-3 divide-y divide-hair-soft">
                {versions.map((v) => {
                  const company = v.job_application_id && companyOf.get(v.job_application_id);
                  return (
                    <li key={v.id} className="py-3 first:pt-0 last:pb-0">
                      <Link
                        href={`/versions/${v.id}`}
                        className="font-display text-sm font-semibold text-ink no-underline hover:underline"
                      >
                        {company || "Not for a job"}
                      </Link>
                      <span className="ml-1.5 text-xs text-ink-faint tabular">{formatDate(v.created_at)}</span>
                      <p className="mt-0.5 text-xs text-ink-muted">{describeDiff(v.diff_stats)}.</p>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-ink-muted">
                None yet.{" "}
                <Link href="/" className="font-medium text-blue-pencil hover:underline">
                  Open an application
                </Link>{" "}
                to make one for it.
              </p>
            )}
          </section>

          <section aria-labelledby="copy-heading" className="card-glass p-5">
            <h2 id="copy-heading" className="heading-card">
              Get a copy
            </h2>
            <div className="mt-3.5 flex flex-wrap items-start gap-2">
              <ActionForm action={createVersion} aria-label="PDF of the full resume">
                <input type="hidden" name="master_id" value={id} />
                <SubmitButton quiet pending="Building the PDF…">
                  Make a PDF of it
                </SubmitButton>
              </ActionForm>
              <SaveCopy name={resume.name} resume={resume.structured_json} />
            </div>
          </section>

          <section aria-label="Delete" className="card-glass p-5">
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
                You can&apos;t delete this resume: its versions are your record of what you sent.
              </p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
