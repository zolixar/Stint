import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { linkLibraryFile } from "@/app/actions";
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
      <section aria-labelledby="folders" className="card-glass p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="folders" className="heading-section">
            Watched folders
          </h2>
          <span className={status.watching ? "pill pill-green" : "pill"}>
            {status.watching ? "Watching live" : "Manual scan"}
          </span>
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
              className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-ground/60 px-3.5 py-2.5 font-mono text-xs"
            >
              <span className={f.exists ? "text-ink" : "text-ink-faint"}>{f.path}</span>
              {!f.exists && <span className="pill">Not created yet</span>}
            </li>
          ))}
        </ul>
        <div className="mt-4">
          <ScanForm />
        </div>
      </section>

      <section aria-labelledby="pdfs" className="card-glass p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 id="pdfs" className="heading-section">
            PDFs
          </h2>
          <span className="pill tabular">{files.length}</span>
        </div>
        {files.length === 0 ? (
          <p className="mt-3 text-sm text-ink-muted">No PDFs found yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-hair text-xs uppercase tracking-[0.06em] text-ink-faint">
                  <th scope="col" className="py-2.5 pr-4 font-display font-semibold">File</th>
                  <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Seen</th>
                  <th scope="col" className="py-2.5 font-display font-semibold">Belongs to</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair-soft">
                {files.map((f) => {
                  const company = f.job_application_id ? companyOf.get(f.job_application_id) : undefined;
                  return (
                    <tr key={f.id} className="align-top">
                      <td className="py-3.5 pr-4">
                        <a
                          href={`/backend/library/files/${f.id}/pdf`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-display font-semibold text-blue-pencil no-underline hover:underline"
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
                            className="font-medium text-blue-pencil hover:underline"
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
                          <span className="mt-1.5 block text-xs text-ink-faint">{f.match_reason}</span>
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
