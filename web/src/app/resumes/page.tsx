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
          <Link href="/resumes/new" className="btn no-underline">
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
      <div className="card-glass mt-8 p-8 text-center">
        <p className="text-ink-muted">
          You haven&apos;t added one yet. Import the PDF you have, or type it in.
        </p>
      </div>
    );
  }
  return (
    <ul className="mt-8 space-y-3">
      {resumes.map((r) => {
        const made = versions.filter((v) => v.master_id === r.id).length;
        return (
          <li key={r.id}>
            <Link
              href={`/resumes/${r.id}`}
              className="card-glass group flex flex-wrap items-center justify-between gap-4 p-5 no-underline transition-transform duration-200 hover:-translate-y-0.5"
            >
              <div className="flex items-center gap-3.5">
                <span className="icon-tile" style={{ "--tile-c": "var(--cat-blue)" } as React.CSSProperties}>
                  <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[1.9]">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M7 3.5h7l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5A1.5 1.5 0 0 1 7.5 3.5Z"
                    />
                  </svg>
                </span>
                <div>
                  <span className="title-section block group-hover:text-brand-lift">{r.name}</span>
                  <span className="mt-0.5 block text-xs text-ink-muted tabular">
                    Edited {formatDate(r.updated_at)}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="pill tabular">{plural(r.bullet_count, "bullet")}</span>
                <span className="pill pill-green tabular">{plural(made, "version")}</span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
