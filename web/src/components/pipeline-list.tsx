"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { setApplicationStatus } from "@/app/actions";
import { StatusSelect } from "@/components/forms";
import {
  CLOSED_STATUSES,
  STATUS_LABEL,
  STATUSES,
  type Application,
  type ApplicationStatus,
} from "@/lib/api/types";
import { dayDelta, formatDate, plural, relativeDays } from "@/lib/format";

/** Quiet proof-room filter bar + stage-grouped tables so larger pipelines stay easy to scan. */
export function PipelineList({
  applications,
  nowIso,
}: {
  applications: Application[];
  nowIso: string;
}) {
  const [query, setQuery] = useState("");
  const [hideClosed, setHideClosed] = useState(false);
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const needle = query.trim().toLowerCase();

  const filtered = useMemo(
    () =>
      applications.filter((a) => {
        if (hideClosed && CLOSED_STATUSES.has(a.status)) return false;
        if (!needle) return true;
        return (
          a.company.toLowerCase().includes(needle) ||
          a.role.toLowerCase().includes(needle) ||
          STATUS_LABEL[a.status].toLowerCase().includes(needle)
        );
      }),
    [applications, hideClosed, needle],
  );

  const byStatus = useMemo(() => {
    const map = new Map<ApplicationStatus, Application[]>(STATUSES.map((s) => [s, []]));
    for (const a of filtered) map.get(a.status)?.push(a);
    return map;
  }, [filtered]);

  const closedCount = useMemo(
    () => applications.filter((a) => CLOSED_STATUSES.has(a.status)).length,
    [applications],
  );

  return (
    <div className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="sr-only" htmlFor="pipeline-filter">
            Filter applications
          </label>
          <input
            id="pipeline-filter"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by company or role…"
            className="field w-64 text-sm"
          />
          {closedCount > 0 && (
            <label className="flex cursor-pointer items-center gap-2 text-sm text-graphite">
              <input
                type="checkbox"
                checked={hideClosed}
                onChange={(e) => setHideClosed(e.target.checked)}
                className="size-3.5 accent-ink"
              />
              Hide closed ({closedCount})
            </label>
          )}
        </div>
        {(needle || hideClosed) && (
          <p className="text-sm text-graphite">
            Showing {filtered.length} of {applications.length}
          </p>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="mt-8 text-graphite">No applications match that filter.</p>
      ) : (
        <div className="mt-10 space-y-12">
          {STATUSES.filter((s) => byStatus.get(s)!.length > 0).map((s) => (
            <StageGroup key={s} status={s} rows={byStatus.get(s)!} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

function StageGroup({
  status,
  rows,
  now,
}: {
  status: ApplicationStatus;
  rows: Application[];
  now: Date;
}) {
  const closed = CLOSED_STATUSES.has(status);
  const headingId = `stage-${status}`;
  return (
    <section aria-labelledby={headingId} className={closed ? "text-graphite" : undefined}>
      <h2 id={headingId} className="scroll-mt-6 font-serif text-xl font-semibold text-ink">
        {STATUS_LABEL[status]}{" "}
        <span className="font-sans text-base font-normal text-graphite">{rows.length}</span>
      </h2>
      <table className="mt-3 w-full table-fixed border-collapse text-left">
        <colgroup>
          <col />
          <col className="hidden w-32 md:table-column" />
          <col className="hidden w-28 md:table-column" />
          <col className="hidden w-32 lg:table-column" />
          <col className="w-48" />
        </colgroup>
        <thead className="sr-only md:not-sr-only">
          <tr className="border-b border-rule text-sm text-graphite">
            <th scope="col" className="py-2 pr-4 font-normal">Company and role</th>
            <th scope="col" className="hidden py-2 pr-4 font-normal md:table-cell">Applied</th>
            <th scope="col" className="hidden py-2 pr-4 font-normal md:table-cell">Follow-up</th>
            <th scope="col" className="hidden py-2 pr-4 font-normal lg:table-cell">Resume sent</th>
            <th scope="col" className="py-2 font-normal">
              <span className="sr-only">Stage</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const due = a.next_follow_up_at ? dayDelta(a.next_follow_up_at, now) : null;
            return (
              <tr key={a.id} className="border-b border-rule align-top last:border-b-0">
                <td className="py-3 pr-4">
                  <Link
                    href={`/applications/${a.id}`}
                    className="font-medium text-ink no-underline hover:underline"
                  >
                    {a.company}
                  </Link>
                  <div className="text-sm text-graphite">{a.role}</div>
                </td>
                <td className="hidden py-3 pr-4 text-sm md:table-cell">
                  {a.applied_at ? (
                    <span title={formatDate(a.applied_at, now)}>{relativeDays(a.applied_at, now)}</span>
                  ) : (
                    <span className="text-graphite">Not yet</span>
                  )}
                </td>
                <td className="hidden py-3 pr-4 text-sm md:table-cell">
                  {a.next_follow_up_at && !closed ? (
                    <span className={due !== null && due < 0 ? "text-red-pencil" : undefined}>
                      {formatDate(a.next_follow_up_at, now)}
                    </span>
                  ) : (
                    <span className="text-graphite">None</span>
                  )}
                </td>
                <td className="hidden py-3 pr-4 text-sm lg:table-cell">
                  {a.version_count ? (
                    plural(a.version_count, "version")
                  ) : (
                    <span className="text-graphite">None linked</span>
                  )}
                </td>
                <td className="py-3">
                  <StatusSelect
                    applicationId={a.id}
                    value={a.status}
                    action={setApplicationStatus}
                    label={`Stage for ${a.company}, ${a.role}`}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
