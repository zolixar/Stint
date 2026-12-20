import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { createMaster } from "@/app/actions";
import { MasterJsonEditor } from "@/components/master-json-editor";
import { api, unwrap } from "@/lib/api/client";
import { formatDate, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Resumes" };

export default function ResumesPage() {
  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="font-serif text-3xl font-semibold tracking-tight">Resumes</h1>
      <p className="mt-2 max-w-prose text-graphite">
        A master resume holds everything you&apos;ve verified about your work. Versions for each
        application are cut from it: bullets can be chosen, reordered and lightly edited, but
        nothing new can be added.
      </p>
      <Suspense fallback={<p className="mt-8 text-graphite">Loading resumes…</p>}>
        <ResumesContent />
      </Suspense>
    </div>
  );
}

async function ResumesContent() {
  await connection();
  const masters = await unwrap(api.GET("/api/master-resumes"));
  const now = new Date();

  return (
    <>
      {masters.length === 0 ? (
        <p className="mt-8 text-graphite">
          No master resume yet. Paste or import one below, or run{" "}
          <code className="font-mono text-sm">python -m app.cli seed</code> in{" "}
          <code className="font-mono text-sm">backend/</code> to load the sample.
        </p>
      ) : (
        <ul className="mt-8 divide-y divide-rule border-y border-rule">
          {masters.map((m) => (
            <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <Link href={`/resumes/${m.id}`} className="font-serif text-lg font-semibold text-ink">
                {m.name}
              </Link>
              <span className="text-sm text-graphite">
                {plural(m.bullet_count, "bullet")}, edited {formatDate(m.updated_at, now)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <details className="mt-12 border-t border-rule pt-6" open={masters.length === 0}>
        <summary className="cursor-pointer font-medium text-blue-pencil">Add a master resume</summary>
        <MasterJsonEditor
          action={createMaster}
          submitLabel="Save master resume"
          helpText="Same shape as backend/seed/seed_resume.json. Every bullet needs a short, stable id like exp.acme.1."
          idPrefix="create-master"
          rows={14}
        />
      </details>
    </>
  );
}
