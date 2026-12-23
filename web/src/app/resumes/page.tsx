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
      <Suspense fallback={<p className="mt-8 text-graphite">Loading resumes…</p>}>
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
      <p className="mt-8 text-graphite">You haven&apos;t added one yet. Import the PDF you have, or type it in.</p>
    );
  }
  return (
    <ul className="mt-8 divide-y divide-rule border-y border-rule">
      {resumes.map((r) => {
        const made = versions.filter((v) => v.master_id === r.id).length;
        return (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-4">
            <Link href={`/resumes/${r.id}`} className="font-serif text-lg font-semibold text-ink">
              {r.name}
            </Link>
            <span className="text-sm text-graphite">
              {plural(r.bullet_count, "bullet")}, {plural(made, "version")} made, edited {formatDate(r.updated_at)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
