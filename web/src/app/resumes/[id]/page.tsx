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
      <Suspense fallback={<p className="text-graphite">Loading resume…</p>}>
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

      <div className="mt-8 grid gap-10 xl:grid-cols-[1fr_18rem]">
        <ResumeSheet resume={resume.structured_json} />

        <aside className="space-y-10">
          <section aria-labelledby="versions-heading">
            <h2 id="versions-heading" className="font-serif text-xl font-semibold">
              Versions made from it
            </h2>
            {versions.length > 0 ? (
              <ul className="mt-3 divide-y divide-rule border-y border-rule">
                {versions.map((v) => {
                  const company = v.job_application_id && companyOf.get(v.job_application_id);
                  return (
                    <li key={v.id} className="py-3">
                      <Link href={`/versions/${v.id}`} className="font-medium text-ink">
                        {company || "Not for a job"}
                      </Link>
                      <span className="text-sm text-graphite">, {formatDate(v.created_at)}</span>
                      <p className="mt-0.5 text-sm text-graphite">{describeDiff(v.diff_stats)}.</p>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-graphite">
                None yet. <Link href="/" className="text-blue-pencil">Open an application</Link> to make one
                for it.
              </p>
            )}
          </section>

          <section aria-labelledby="copy-heading">
            <h2 id="copy-heading" className="font-serif text-xl font-semibold">
              Get a copy
            </h2>
            <div className="mt-3 flex flex-wrap items-start gap-2">
              <ActionForm action={createVersion} aria-label="PDF of the full resume">
                <input type="hidden" name="master_id" value={id} />
                <SubmitButton quiet pending="Building the PDF…">
                  Make a PDF of it
                </SubmitButton>
              </ActionForm>
              <SaveCopy name={resume.name} resume={resume.structured_json} />
            </div>
          </section>

          <section aria-label="Delete" className="border-t border-rule pt-6">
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
              <p className="text-sm text-graphite">
                You can&apos;t delete this resume: its versions are your record of what you sent.
              </p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
