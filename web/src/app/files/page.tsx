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
import { formatDate, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Files" };

export default function FilesPage() {
  return (
    <div className="max-w-5xl">
      <PageHeader title="Files">
        For resumes you make outside Stint. Save the PDF in one of these folders and Stint keeps a copy,
        so the exact file you sent is still here after you overwrite it.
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
  const companyOf = new Map(applications.map((a) => [a.id, a.company]));
  const appOptions = applications.map(({ id, company }) => ({ id, company }));

  return (
    <div className="mt-8 space-y-6">
      <section aria-labelledby="folders" className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="folders" className="title-card">
            Watched folders
          </h2>
          <Chip mark={status.watching ? "done" : undefined}>
            {status.watching ? "Watching live" : "Manual scan"}
          </Chip>
        </div>
        <p className="mt-1.5 text-sm text-ink-muted">
          {status.watching
            ? "Stint watches these folders automatically while it's open."
            : "The Mac app watches them while it's open. Here you can look for new PDFs by hand."}
        </p>
        <ul className="mt-4 space-y-2">
          {status.folders.map((f) => (
            <li
              key={f.path}
              className="flex flex-wrap items-center justify-between gap-2 inset px-3.5 py-2.5"
            >
              <span className={`font-mono text-xs break-all ${f.exists ? "" : "text-ink-muted"}`}>{f.path}</span>
              {!f.exists && <span className="chip">Not created yet</span>}
            </li>
          ))}
        </ul>
        <div className="mt-4">
          <ScanForm />
        </div>
      </section>

      <section aria-labelledby="pdfs" className="card p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 id="pdfs" className="title-card">
            PDFs
          </h2>
          <span className="chip">{files.length}</span>
        </div>
        {files.length === 0 ? (
          <p className="mt-3 text-sm text-ink-muted">No PDFs found yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-hairline text-label text-ink-muted">
                  <th scope="col" className="py-2.5 pr-4 font-medium">File</th>
                  <th scope="col" className="py-2.5 pr-4 font-medium">Seen</th>
                  <th scope="col" className="py-2.5 font-medium">Belongs to</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {files.map((f) => {
                  const company = f.job_application_id ? companyOf.get(f.job_application_id) : undefined;
                  return (
                    <tr key={f.id} className="align-top">
                      <td className="py-3.5 pr-4">
                        <a
                          href={`/backend/library/files/${f.id}/pdf`}
                          target="_blank"
                          rel="noreferrer"
                          className="link font-semibold"
                        >
                          {f.name}
                        </a>
                        <span className="mt-0.5 block text-xs text-ink-muted tabular">
                          {f.page_count !== null && plural(f.page_count, "page")}
                          {f.revision > 1 && `, saved over ${plural(f.revision - 1, "time")}`}
                        </span>
                      </td>
                      <td className="py-3.5 pr-4 whitespace-nowrap tabular text-ink-muted">
                        {formatDate(f.first_seen_at)}
                      </td>
                      <td className="py-3.5">
                        {f.resume_version_id ? (
                          <Link
                            href={`/versions/${f.resume_version_id}`}
                            className="link"
                          >
                            {company ? `Your version for ${company}` : "A version from Stint"}
                          </Link>
                        ) : (
                          <ActionForm action={linkLibraryFile} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="file_id" value={f.id} />
                            <ApplicationSelect
                              label={`Application for ${f.name}`}
                              value={f.job_application_id}
                              applications={appOptions}
                            />
                            <SubmitButton quiet pending="Saving…">
                              Save
                            </SubmitButton>
                          </ActionForm>
                        )}
                        {f.match_reason && (
                          <span className="mt-1.5 block text-xs text-ink-muted">{f.match_reason}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
