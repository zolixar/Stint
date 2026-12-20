import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { createVersion, deleteMaster, updateMaster } from "@/app/actions";
import { ActionForm, ConfirmDeleteForm, SubmitButton } from "@/components/forms";
import { MasterJsonEditor } from "@/components/master-json-editor";
import { ResumeSheet } from "@/components/resume-sheet";
import { ApiError, api, unwrap } from "@/lib/api/client";
import type { Application, Master } from "@/lib/api/types";
import { describeDiff } from "@/lib/diff-text";
import { formatDate, parsePositiveInt } from "@/lib/format";

export async function generateMetadata({
  params,
}: PageProps<"/resumes/[id]">): Promise<Metadata> {
  const id = parsePositiveInt((await params).id);
  if (id === null) return { title: "Master resume" };
  try {
    const master = await unwrap(
      api.GET("/api/master-resumes/{master_id}", { params: { path: { master_id: id } } }),
    );
    return { title: master.name };
  } catch {
    return { title: "Master resume" };
  }
}

export default function MasterPage({ params }: PageProps<"/resumes/[id]">) {
  return (
    <div className="mx-auto max-w-6xl">
      <p className="text-sm">
        <Link href="/resumes" className="text-graphite">
          Resumes
        </Link>
      </p>
      <Suspense fallback={<p className="mt-6 text-graphite">Loading resume…</p>}>
        <MasterView params={params} />
      </Suspense>
    </div>
  );
}

async function MasterView({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const id = parsePositiveInt((await params).id);
  if (id === null) notFound();
  let master: Master;
  try {
    master = await unwrap(
      api.GET("/api/master-resumes/{master_id}", { params: { path: { master_id: id } } }),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const [versions, applications] = await Promise.all([
    unwrap(api.GET("/api/resumes/versions", { params: { query: { master_id: id } } })),
    unwrap(api.GET("/api/applications")),
  ]);
  const appById = new Map<number, Application>(applications.map((a) => [a.id, a]));
  const now = new Date();

  return (
    <>
      <header className="mt-2 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl font-semibold tracking-tight">{master.name}</h1>
          <p className="mt-1 text-sm text-graphite">
            Master resume, last edited {formatDate(master.updated_at, now)}. Ids in the margin are
            how versions refer to each line.
          </p>
        </div>
      </header>

      <div className="mt-8 grid gap-10 xl:grid-cols-[1fr_18rem]">
        <div>
          <ResumeSheet resume={master.structured_json} />

          <details className="mt-10 border-t border-rule pt-6">
            <summary className="cursor-pointer font-medium text-blue-pencil">Edit master resume</summary>
            <p className="mt-2 max-w-prose text-sm text-graphite">
              Changes are validated against the resume schema before saving. Existing versions keep
              their own snapshot of the master as it was when they were created.
            </p>
            <MasterJsonEditor
              key={master.updated_at}
              action={updateMaster}
              masterId={master.id}
              initialName={master.name}
              initialJson={JSON.stringify(master.structured_json, null, 2)}
              submitLabel="Save changes"
              helpText="Keep existing bullet ids stable so future diffs stay traceable."
              idPrefix="edit-master"
              rows={22}
            />
          </details>
        </div>

        <aside aria-labelledby="versions-heading">
          <h2 id="versions-heading" className="font-serif text-xl font-semibold">
            Versions
          </h2>
          {versions.length ? (
            <ul className="mt-3 divide-y divide-rule border-y border-rule">
              {versions.map((v) => {
                const app = v.job_application_id ? appById.get(v.job_application_id) : undefined;
                return (
                  <li key={v.id} className="py-3">
                    <Link href={`/versions/${v.id}`} className="font-medium text-ink">
                      Version {v.id}
                    </Link>
                    <span className="text-sm text-graphite">
                      {app ? ` for ${app.company}` : ", not linked"}
                    </span>
                    <p className="mt-0.5 text-sm text-graphite">{describeDiff(v.diff_stats)}</p>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-graphite">No versions cut from this master yet.</p>
          )}
          <ActionForm action={createVersion} className="mt-5" aria-label="Snapshot">
            <input type="hidden" name="master_id" value={master.id} />
            <SubmitButton quiet pending="Creating…">
              Snapshot as a version
            </SubmitButton>
            <p className="mt-2 text-sm text-graphite">
              To make a version for a job, start from its application page.
            </p>
          </ActionForm>

          <section aria-label="Delete master resume" className="mt-10 border-t border-rule pt-6">
            {versions.length === 0 ? (
              <ConfirmDeleteForm
                action={deleteMaster}
                hiddenName="master_id"
                hiddenValue={master.id}
                description="Deleting removes this master resume permanently. It can't be undone."
                label="Delete master"
                confirmLabel="Yes, delete permanently"
              />
            ) : (
              <p className="text-sm text-graphite">
                This master can&apos;t be deleted because versions were cut from it.
              </p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
