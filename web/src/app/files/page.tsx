import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { linkLibraryFile } from "@/app/actions";
import { ActionForm, ApplicationSelect, SubmitButton } from "@/components/forms";
import { ScanForm } from "@/components/inbox-controls";
import { api, unwrap } from "@/lib/api/client";
import { formatDate, shortSha } from "@/lib/format";

export const metadata: Metadata = { title: "Files" };

export default function FilesPage() {
  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="font-serif text-3xl font-semibold tracking-tight">Files</h1>
      <p className="mt-2 max-w-prose text-graphite">
        Every PDF that lands in your resume folders is kept as its own version, so the exact file
        you sent is still here after you overwrite it.
      </p>
      <Suspense fallback={<p className="mt-8 text-graphite">Loading files…</p>}>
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
    <>
      <section aria-labelledby="folders" className="mt-8">
        <h2 id="folders" className="font-serif text-xl font-semibold">
          Folders
        </h2>
        <p className="mt-1 text-sm text-graphite">
          {status.watching
            ? "Watching for new and changed PDFs."
            : "Not watching right now: the desktop app watches these folders while it's open. You can still scan them by hand."}
        </p>
        <ul className="mt-3 space-y-1 font-mono text-sm">
          {status.folders.map((f) => (
            <li key={f.path} className={f.exists ? undefined : "text-graphite"}>
              {f.path}
              {!f.exists && <span className="font-sans"> (doesn&apos;t exist yet)</span>}
            </li>
          ))}
        </ul>
        <div className="mt-4">
          <ScanForm />
        </div>
      </section>

      <section aria-labelledby="pdfs" className="mt-10">
        <h2 id="pdfs" className="font-serif text-xl font-semibold">
          PDFs
        </h2>
        {files.length === 0 ? (
          <p className="mt-2 text-graphite">No PDFs found yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-3 w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-ink text-graphite">
                  <th scope="col" className="py-2 pr-4 font-normal">File</th>
                  <th scope="col" className="py-2 pr-4 font-normal">Seen</th>
                  <th scope="col" className="py-2 font-normal">Belongs to</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => {
                  const company = f.job_application_id ? companyOf.get(f.job_application_id) : undefined;
                  return (
                    <tr key={f.id} className="border-b border-rule align-top">
                      <td className="py-3 pr-4">
                        <a
                          href={`/backend/library/files/${f.id}/pdf`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-blue-pencil"
                        >
                          {f.name}
                        </a>
                        <span className="block text-xs text-graphite">
                          Revision {f.revision}, {f.page_count ?? "?"} page{f.page_count === 1 ? "" : "s"},{" "}
                          {shortSha(f.sha256)}
                        </span>
                      </td>
                      <td className="py-3 pr-4 whitespace-nowrap">{formatDate(f.first_seen_at)}</td>
                      <td className="py-3">
                        {f.resume_version_id ? (
                          <Link href={`/versions/${f.resume_version_id}`} className="text-blue-pencil">
                            Version {f.resume_version_id}
                            {company ? ` for ${company}` : ""}
                          </Link>
                        ) : (
                          <ActionForm action={linkLibraryFile} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="file_id" value={f.id} />
                            <ApplicationSelect
                              id={`link-${f.id}`}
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
                          <span className="mt-1 block text-xs text-graphite">{f.match_reason}</span>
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
    </>
  );
}
