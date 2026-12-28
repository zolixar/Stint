import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { FirstRun } from "@/components/first-run";
import { PageHeader } from "@/components/page-header";
import { PipelineList } from "@/components/pipeline-list";
import { api, getWorkspace, unwrap } from "@/lib/api/client";
import {
  CLOSED_STATUSES,
  STATUS_LABEL,
  STATUSES,
  groupByStatus,
  type Application,
  type ApplicationStatus,
} from "@/lib/api/types";
import { dayDelta, relativeDays } from "@/lib/format";

export const metadata: Metadata = { title: "Applications" };

export default function HomePage() {
  return (
    <div className="max-w-6xl">
      <Suspense fallback={<p className="text-graphite">Loading…</p>}>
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
        title="Applications"
        actions={
          <Link href="/applications/new" className="btn no-underline">
            Add a job
          </Link>
        }
      />
      {starting && <FirstRun resume={resumes[0]} job={toStartWith(applications)} />}
      {applications.length === 0 ? (
        <p className="mt-10 text-graphite">
          No applications yet. Add a job you&apos;d like to apply to.
        </p>
      ) : (
        <>
          <StageStrip byStatus={groupByStatus(applications)} />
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

/** Where everything sits: one segment per stage, width proportional to its count. */
function StageStrip({ byStatus }: { byStatus: Map<ApplicationStatus, Application[]> }) {
  return (
    <section aria-label="Applications by stage" className="mt-8">
      <div className="overflow-x-auto pb-1">
        <ol className="flex min-w-[34rem] gap-1">
          {STATUSES.map((s) => {
            const count = byStatus.get(s)!.length;
            const closed = CLOSED_STATUSES.has(s);
            const inner = (
              <>
                <span
                  aria-hidden
                  className={`block h-2 rounded-[1px] ${
                    count === 0
                      ? "bg-wash"
                      : closed
                        ? "bg-[repeating-linear-gradient(135deg,var(--color-graphite)_0_2px,transparent_2px_5px)]"
                        : "bg-ink group-hover:bg-blue-pencil"
                  }`}
                />
                <span className="mt-2 block truncate text-sm text-graphite">{STATUS_LABEL[s]}</span>
                <span
                  className={`block font-serif text-2xl tabular-nums ${count ? "text-ink" : "text-graphite"}`}
                >
                  {count}
                </span>
              </>
            );
            return (
              <li
                key={s}
                className="min-w-[4.25rem]"
                style={{ flex: `${Math.max(count, 0.55)} 1 0%` }}
              >
                {count > 0 ? (
                  <a
                    href={`#stage-${s}`}
                    className="group block no-underline"
                    aria-label={`${STATUS_LABEL[s]}: ${count}`}
                  >
                    {inner}
                  </a>
                ) : (
                  <div className="block">{inner}</div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

function Attention({ applications, now }: { applications: Application[]; now: Date }) {
  const open = applications.filter((a) => !CLOSED_STATUSES.has(a.status));
  const followUps = open
    .filter((a) => a.next_follow_up_at && dayDelta(a.next_follow_up_at, now) <= 1)
    .sort((a, b) => a.next_follow_up_at!.localeCompare(b.next_follow_up_at!));
  const stale = open.filter((a) => a.ghost.level !== "none");
  if (followUps.length === 0 && stale.length === 0) return null;

  return (
    <section aria-labelledby="attention" className="mt-10 border-l-2 border-ink pl-4">
      <h2 id="attention" className="font-semibold">
        Needs attention
      </h2>
      <ul className="mt-2 space-y-1.5">
        {followUps.map((a) => {
          const days = dayDelta(a.next_follow_up_at!, now);
          return (
            <li key={`f${a.id}`}>
              <Link href={`/applications/${a.id}`} className="font-medium text-ink">
                {a.company}
              </Link>{" "}
              <span className={days < 0 ? "text-red-pencil" : "text-graphite"}>
                {days < 0
                  ? `follow-up was due ${relativeDays(a.next_follow_up_at, now)}`
                  : `follow up ${relativeDays(a.next_follow_up_at, now)}`}
              </span>
            </li>
          );
        })}
        {stale.map((a) => (
          <li key={`g${a.id}`}>
            <Link href={`/applications/${a.id}`} className="font-medium text-ink">
              {a.company}
            </Link>{" "}
            <span className={a.ghost.level === "likely" ? "text-red-pencil" : "text-amber"}>
              {a.ghost.level === "likely"
                ? "may not really be hiring for this"
                : "has had this open for a while"}
              : {a.ghost.reasons.join(", ")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
