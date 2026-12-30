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

const STAGE_COLOR: Record<ApplicationStatus, string> = {
  Saved: "var(--cat-slate)",
  Applied: "var(--cat-blue)",
  OA: "var(--cat-purple)",
  Interview: "var(--amber)",
  Offer: "var(--green)",
  Ghosted: "var(--ink-faint)",
  Rejected: "var(--cat-coral)",
};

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
          <Link href="/applications/new" className="btn no-underline">
            Add a job
          </Link>
        }
      />
      {starting && <FirstRun resume={resumes[0]} job={toStartWith(applications)} />}
      {applications.length === 0 ? (
        <div className="card-glass mt-8 p-8 text-center">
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

/** Pipeline summary strip inside a top-lit glass card with categorical bars and tabular counts. */
function StageStrip({
  byStatus,
  total,
}: {
  byStatus: Map<ApplicationStatus, Application[]>;
  total: number;
}) {
  return (
    <section aria-label="Applications by stage" className="card-glass mt-7 p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="eyebrow">Pipeline breakdown</p>
        <span className="pill tabular">{total} total</span>
      </div>
      <ol className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7">
        {STATUSES.map((s) => {
          const count = byStatus.get(s)!.length;
          const share = total > 0 ? Math.round((count / total) * 100) : 0;
          const color = STAGE_COLOR[s];
          const inner = (
            <div className="rounded-[14px] bg-ground/45 p-3 transition-colors group-hover:bg-well/70">
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate font-display text-xs font-semibold text-ink-muted" title={STATUS_LABEL[s]}>
                  {STATUS_LABEL[s]}
                </span>
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: count > 0 ? color : "var(--well)" }}
                />
              </div>
              <span
                className={`mt-1.5 block font-display text-2xl font-bold tabular ${
                  count ? "text-ink" : "text-ink-faint"
                }`}
              >
                {count}
              </span>
              <div className="progress-track mt-2.5">
                <span
                  aria-hidden
                  className="progress-fill"
                  style={{
                    width: `${count > 0 ? Math.max(share, 12) : 1.5}%`,
                    background: color,
                    opacity: count > 0 ? 1 : 0.45,
                  }}
                />
              </div>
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

  const hasOverdue =
    followUps.some((a) => dayDelta(a.next_follow_up_at!, now) < 0) ||
    stale.some((a) => a.ghost.level === "likely");

  return (
    <section
      aria-labelledby="attention"
      className={`card-glass mt-5 p-5 ${hasOverdue ? "card-glass-warn" : ""}`}
    >
      <div className="flex items-center gap-3">
        <span className="icon-tile" style={{ "--tile-c": "var(--amber)" } as React.CSSProperties}>
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[2]">
            <circle cx="12" cy="12" r="9" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5v5l3 1.5" />
          </svg>
        </span>
        <div>
          <h2 id="attention" className="heading-card">
            Needs attention
          </h2>
          <p className="text-xs text-ink-muted">Follow-ups due and long-open listings</p>
        </div>
      </div>
      <ul className="mt-4 divide-y divide-hair-soft">
        {followUps.map((a) => {
          const days = dayDelta(a.next_follow_up_at!, now);
          return (
            <li key={`f${a.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <Link href={`/applications/${a.id}`} className="font-display font-semibold text-ink no-underline hover:underline">
                {a.company}
              </Link>
              <span className={days < 0 ? "pill pill-red" : "pill pill-amber"}>
                {days < 0
                  ? `Follow-up was due ${relativeDays(a.next_follow_up_at, now)}`
                  : `Follow up ${relativeDays(a.next_follow_up_at, now)}`}
              </span>
            </li>
          );
        })}
        {stale.map((a) => (
          <li key={`g${a.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
            <Link href={`/applications/${a.id}`} className="font-display font-semibold text-ink no-underline hover:underline">
              {a.company}
            </Link>
            <span className={a.ghost.level === "likely" ? "pill pill-red" : "pill pill-amber"}>
              {a.ghost.level === "likely"
                ? "May not really be hiring"
                : "Open for a while"}
              : {a.ghost.reasons.join(", ")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
