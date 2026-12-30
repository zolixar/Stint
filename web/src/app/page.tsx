import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { Chip } from "@/components/chip";
import { FirstRun } from "@/components/first-run";
import { PageHeader } from "@/components/page-header";
import { PipelineList } from "@/components/pipeline-list";
import { api, getWorkspace, unwrap } from "@/lib/api/client";
import {
  CLOSED_STATUSES,
  STAGE_COLOR,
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
        title="Applications"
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
          <StageStrip byStatus={groupByStatus(applications)} total={applications.length} />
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

/** How many applications each stage has, in the colour of the stage. */
function StageStrip({
  byStatus,
  total,
}: {
  byStatus: Map<ApplicationStatus, Application[]>;
  total: number;
}) {
  return (
    <section aria-label="Applications by stage" className="card mt-7 p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="group-label">Pipeline breakdown</p>
        <span className="chip">{total} total</span>
      </div>
      <ol className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7">
        {STATUSES.map((s) => {
          const count = byStatus.get(s)!.length;
          const share = total > 0 ? Math.round((count / total) * 100) : 0;
          const color = STAGE_COLOR[s];
          const inner = (
            <div className="rounded-row bg-surface p-3 group-hover:bg-selection">
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate text-xs font-medium text-ink-muted" title={STATUS_LABEL[s]}>
                  {STATUS_LABEL[s]}
                </span>
                <span
                  aria-hidden
                  className="stage-dot size-2 shrink-0 rounded-full"
                  style={{ background: count > 0 ? color : "var(--selection)" }}
                />
              </div>
              <span
                className={`mt-1.5 block text-2xl font-semibold tabular ${
                  count ? "text-ink" : "text-ink-muted"
                }`}
              >
                {count}
              </span>
              <span aria-hidden className="progress mt-2.5">
                <span
                  style={{ "--done": count > 0 ? Math.max(share, 12) : 0, background: color } as React.CSSProperties}
                />
              </span>
            </div>
          );
          return (
            <li key={s} className="min-w-0">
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
    <section
      aria-labelledby="attention"
      className="card mt-5 p-5"
    >
      <div className="flex items-center gap-3">
        <span className="tile">
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[2]">
            <circle cx="12" cy="12" r="9" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5v5l3 1.5" />
          </svg>
        </span>
        <div>
          <h2 id="attention" className="title-section">
            Needs attention
          </h2>
          <p className="text-xs text-ink-muted">Follow-ups due and long-open listings</p>
        </div>
      </div>
      <ul className="mt-4 divide-y divide-hairline">
        {followUps.map((a) => {
          const days = dayDelta(a.next_follow_up_at!, now);
          return (
            <li key={`f${a.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <Link href={`/applications/${a.id}`} className="font-semibold text-ink no-underline hover:underline">
                {a.company}
              </Link>
              <Chip mark={days < 0 ? "attention" : "soon"}>
                {days < 0
                  ? `Follow-up was due ${relativeDays(a.next_follow_up_at, now)}`
                  : `Follow up ${relativeDays(a.next_follow_up_at, now)}`}
              </Chip>
            </li>
          );
        })}
        {stale.map((a) => (
          <li key={`g${a.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
            <Link href={`/applications/${a.id}`} className="font-semibold text-ink no-underline hover:underline">
              {a.company}
            </Link>
            <Chip mark={a.ghost.level === "likely" ? "attention" : "soon"}>
              {a.ghost.level === "likely"
                ? "May not really be hiring"
                : "Open for a while"}
              : {a.ghost.reasons.join(", ")}
            </Chip>
          </li>
        ))}
      </ul>
    </section>
  );
}
