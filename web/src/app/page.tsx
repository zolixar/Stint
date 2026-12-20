import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { PipelineList } from "@/components/pipeline-list";
import { api, unwrap } from "@/lib/api/client";
import {
  CLOSED_STATUSES,
  STATUS_LABEL,
  STATUSES,
  type Application,
  type ApplicationStatus,
} from "@/lib/api/types";
import { dayDelta, plural, relativeDays } from "@/lib/format";

export const metadata: Metadata = { title: "Pipeline" };

export default function PipelinePage() {
  return (
    <div className="mx-auto max-w-6xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-serif text-3xl font-semibold tracking-tight">Pipeline</h1>
        <Link href="/applications/new" className="btn no-underline">
          Add application
        </Link>
      </header>
      <Suspense fallback={<p className="mt-10 text-graphite">Loading applications…</p>}>
        <Pipeline />
      </Suspense>
    </div>
  );
}

async function Pipeline() {
  await connection();
  const now = new Date();
  const applications = await unwrap(api.GET("/api/applications"));

  if (applications.length === 0) {
    return (
      <div className="mt-12 max-w-prose">
        <p className="text-lg">Nothing tracked yet.</p>
        <p className="mt-2 text-graphite">
          Add a job you&apos;re considering and paste its description, so the posting is saved even
          if it comes down. To explore with sample data, run{" "}
          <code className="font-mono text-sm">python -m app.cli seed --demo</code> in{" "}
          <code className="font-mono text-sm">backend/</code>.
        </p>
      </div>
    );
  }

  const byStatus = new Map<ApplicationStatus, Application[]>(STATUSES.map((s) => [s, []]));
  for (const a of applications) byStatus.get(a.status)?.push(a);

  return (
    <>
      <StageStrip byStatus={byStatus} total={applications.length} />
      <Attention applications={applications} now={now} />
      <PipelineList applications={applications} nowIso={now.toISOString()} />
    </>
  );
}

/** Where everything sits: one segment per stage, width proportional to its count. */
function StageStrip({
  byStatus,
  total,
}: {
  byStatus: Map<ApplicationStatus, Application[]>;
  total: number;
}) {
  return (
    <section aria-label="Applications by stage" className="mt-8">
      <p className="text-sm text-graphite">{plural(total, "application")} tracked</p>
      <div className="mt-3 overflow-x-auto pb-1">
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
                  className={`block font-serif text-2xl tabular-nums ${count ? "text-ink" : "text-graphite/60"}`}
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
              {a.ghost.level === "likely" ? "may be a ghost listing" : "listing worth watching"}:{" "}
              {a.ghost.reasons.join("; ")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
