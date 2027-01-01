import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { Mark } from "@/components/chip";
import { FirstRun } from "@/components/first-run";
import { PageHeader } from "@/components/page-header";
import { PipelineList } from "@/components/pipeline-list";
import { api, getWorkspace, unwrap } from "@/lib/api/client";
import { CLOSED_STATUSES, type Application } from "@/lib/api/types";
import { needsAttention, type Need } from "@/lib/attention";

export const metadata: Metadata = { title: "Applications" };

export default function HomePage() {
  return (
    <div className="max-w-6xl">
      <Suspense fallback={<p className="text-sm text-ink-muted">Loading…</p>}>
        <Home />
      </Suspense>
    </div>
  );
}

async function Home() {
  await connection();
  const now = new Date();
  const [applications, resumes, workspace] = await Promise.all([
    unwrap(api.GET("/api/applications")),
    unwrap(api.GET("/api/master-resumes")),
    unwrap(getWorkspace()),
  ]);
  const starting = workspace.versions === 0;
  if (starting && applications.length === 0) return <FirstRun resume={resumes[0]} job={undefined} />;

  return (
    <>
      <PageHeader
        title={
          <>
            Applications{" "}
            {applications.length > 0 && (
              <span className="text-xl font-medium text-ink-muted tabular">{applications.length}</span>
            )}
          </>
        }
        actions={
          <Link href="/applications/new" className={starting ? "btn" : "btn btn-primary"}>
            Add a job
          </Link>
        }
      />
      {starting && <FirstRun resume={resumes[0]} job={toStartWith(applications)} />}
      {applications.length === 0 ? (
        <div className="card mt-8 p-8 text-center">
          <p className="text-ink-muted">
            No applications yet. Add a job you&apos;d like to apply to.
          </p>
        </div>
      ) : (
        <>
          <Attention applications={applications} now={now} />
          <PipelineList
            applications={applications}
            hasResume={resumes.length > 0}
            nowIso={now.toISOString()}
          />
        </>
      )}
    </>
  );
}

/** The job to make a first version for: one you haven't applied to yet, or else one still open. */
function toStartWith(applications: Application[]): Application | undefined {
  return (
    applications.find((a) => a.status === "Saved") ??
    applications.find((a) => !CLOSED_STATUSES.has(a.status)) ??
    applications[0]
  );
}

const AT_FIRST = 3;

/** What to look at today, from every application whatever the list below is narrowed to. */
function Attention({ applications, now }: { applications: Application[]; now: Date }) {
  const needs = needsAttention(applications, now);
  if (needs.length === 0) return null;
  const more = needs.slice(AT_FIRST);
  return (
    <section aria-labelledby="attention" className="card mt-5 px-5 py-4">
      <h2 id="attention" className="title-section tabular">
        Needs attention <span className="text-sm font-medium text-ink-muted">{needs.length}</span>
      </h2>
      <Needs of={needs.slice(0, AT_FIRST)} />
      {more.length > 0 && (
        <details className="group/more border-t border-hairline pt-2.5">
          <summary className="link w-fit cursor-pointer text-sm tabular">
            <span className="group-open/more:hidden">Show {more.length} more</span>
            <span className="hidden group-open/more:inline">Show fewer</span>
          </summary>
          <Needs of={more} />
        </details>
      )}
    </section>
  );
}

function Needs({ of }: { of: Need[] }) {
  return (
    <ul className="mt-1 divide-y divide-hairline">
      {of.map(({ application: a, due, listing }) => (
        <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-2.5 text-sm">
          <Link href={`/applications/${a.id}`} className="hit min-w-0 break-words text-ink no-underline hover:underline">
            <strong className="font-semibold">{a.company}</strong>, {a.role}
          </Link>
          <span className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 tabular text-ink-muted">
            {listing && <span className="first-letter:uppercase">{listing}</span>}
            {due && (
              <span className={`inline-flex items-center gap-1.5 ${due.late ? "font-semibold text-alert" : "text-ink"}`}>
                <Mark name={due.late ? "attention" : "soon"} />
                <span>
                  Follow up: {due.label} <span className="font-normal text-ink-muted">({due.date})</span>
                </span>
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
