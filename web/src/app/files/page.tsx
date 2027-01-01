import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { linkLibraryFile } from "@/app/actions";
import { Chip } from "@/components/chip";
import { ActionForm, ApplicationSelect, SubmitButton } from "@/components/forms";
import { ScanForm } from "@/components/inbox-controls";
import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api/client";
import { formatTime, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Files" };

export default function FilesPage() {
  return (
    <div className="max-w-5xl">
      <PageHeader title="Files">
        For resumes you make outside Stint. Save the PDF in one of these folders and Stint keeps a copy of each
        revision, also after you overwrite it.
      </PageHeader>
      <Suspense fallback={<p className="mt-8 text-sm text-ink-muted">Loading files…</p>}>
        <FilesView />
      </Suspense>
    </div>
  );
}

async function FilesView() {
  await connection();
  const [status, files, applications] = await Promise.all([
    unwrap(api.GET("/api/library/status")),
    unwrap(api.GET("/api/library/files", { params: { query: {} } })),
    unwrap(api.GET("/api/applications")),
  ]);
  const jobOf = new Map(applications.map((a) => [a.id, `${a.company}, ${a.role}`]));
  const options = applications.map(({ id, company, role, sample }) => ({ id, company, role, sample }));
  const missing = status.folders.some((f) => !f.exists);

  return (
    <div className="mt-6 space-y-6">
      <section aria-labelledby="folders" className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id="folders" className="title-section">
              Watched folders
            </h2>
            <Chip mark={status.watching ? "done" : undefined}>
              {status.watching ? "Watching live" : "Scanned by hand"}
            </Chip>
          </div>
          <ScanForm />
        </div>
        <details className="mt-3 text-sm" open={missing || files.length === 0}>
          <summary className="w-fit cursor-pointer font-medium">
            {plural(status.folders.length, "folder")}
            {missing && ", not all of them created yet"}
          </summary>
          <p className="mt-2 text-ink-muted">
            {status.watching
              ? "Stint looks at these by itself while it's open."
              : "The Mac app watches these while it's open. Here you press Scan now."}
          </p>
          <ul className="mt-3 space-y-2">
            {status.folders.map((f) => (
              <li key={f.path} className="inset flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <span className={`font-mono text-xs break-all select-all ${f.exists ? "" : "text-ink-muted"}`}>
                  {f.path}
                </span>
                {!f.exists && <span className="chip">Not created yet</span>}
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section aria-labelledby="pdfs" className="card p-5 sm:p-6">
        <h2 id="pdfs" className="title-section tabular">
          PDFs ({files.length})
        </h2>
        {files.length === 0 ? (
          <p className="mt-2 max-w-prose text-sm text-ink-muted">
            No PDFs found yet. Save one in {status.folders[0]?.path ?? "a watched folder"}, then press Scan now.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-hairline">
            {files.map((f) => {
              const job = f.job_application_id ? jobOf.get(f.job_application_id) : undefined;
              return (
                <li key={f.id} className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3 py-4 last:pb-0">
                  <div className="min-w-0 flex-1 basis-64">
                    <a
                      href={`/backend/library/files/${f.id}/pdf`}
                      target="_blank"
                      rel="noreferrer"
                      className="link text-sm font-semibold break-words"
                    >
                      {f.name}
                    </a>
                    <p className="mt-0.5 text-xs text-ink-muted tabular">
                      {f.revision > 1 ? `Revision ${f.revision}, seen` : "Seen"} {formatTime(f.first_seen_at)}
                      {f.page_count !== null && `, ${plural(f.page_count, "page")}`}
                    </p>
                  </div>
                  <div className="min-w-0 basis-80 text-sm">
                    {f.resume_version_id ? (
                      <Link href={`/versions/${f.resume_version_id}`} className="link">
                        {job ? `Your version for ${job}` : "A version from Stint"}
                      </Link>
                    ) : (
                      <ActionForm action={linkLibraryFile} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="file_id" value={f.id} />
                        <ApplicationSelect
                          label={`Application for ${f.name}`}
                          value={f.job_application_id}
                          applications={options}
                        />
                        <SubmitButton quiet pending="Saving…">
                          Save
                        </SubmitButton>
                      </ActionForm>
                    )}
                    {f.match_reason && (
                      <p className="mt-1.5 text-xs text-ink-muted first-letter:uppercase">{f.match_reason}</p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
