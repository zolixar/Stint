import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api/client";
import { formatDate, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Resumes" };

export default function ResumesPage() {
  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Resumes"
        actions={
          <Link href="/resumes/new" className="btn btn-primary">
            Add a resume
          </Link>
        }
      >
        Your full resume holds everything you&apos;ve done. Stint picks from it for each job and never
        changes it. Most people need only one.
      </PageHeader>
      <Suspense fallback={<p className="mt-8 text-sm text-ink-muted">Loading resumes…</p>}>
        <ResumeList />
      </Suspense>
    </div>
  );
}

async function ResumeList() {
  await connection();
  const [resumes, versions] = await Promise.all([
    unwrap(api.GET("/api/master-resumes")),
    unwrap(api.GET("/api/resumes/versions", { params: { query: {} } })),
  ]);
  if (resumes.length === 0) {
    return (
      <div className="card mt-6 p-8 text-center">
        <p className="text-ink-muted">
          You haven&apos;t added one yet. Import the PDF you have, or type it in.
        </p>
      </div>
    );
  }
  return (
    <ul className="card mt-6 divide-y divide-hairline px-5">
      {resumes.map((r) => {
        const made = versions.filter((v) => v.master_id === r.id).length;
        return (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
            <div className="min-w-0 flex-1 basis-60">
              <Link
                href={`/resumes/${r.id}`}
                className="title-section break-words text-ink no-underline hover:underline"
              >
                {r.name}
              </Link>
              {r.sample && <span className="chip ml-2.5 align-middle">Sample</span>}
              <p className="mt-0.5 text-sm text-ink-muted tabular">
                Edited {formatDate(r.updated_at)} · {plural(r.bullet_count, "bullet")} ·{" "}
                {made ? plural(made, "version") : "no versions yet"}
              </p>
            </div>
            <Link href={`/resumes/${r.id}/edit`} className="btn" aria-label={`Edit ${r.name}`}>
              Edit
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
