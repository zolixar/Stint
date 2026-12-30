"use client";

import Link from "next/link";
import { useId, useState } from "react";

import { setApplicationStatus } from "@/app/actions";
import { StatusSelect } from "@/components/forms";
import {
  CLOSED_STATUSES,
  STATUS_LABEL,
  STATUSES,
  groupByStatus,
  type Application,
  type ApplicationStatus,
} from "@/lib/api/types";
import { formatDate, relativeDays } from "@/lib/format";
import { nextStep } from "@/lib/next-step";

const STAGE_DOT: Record<ApplicationStatus, string> = {
  Saved: "var(--cat-slate)",
  Applied: "var(--cat-blue)",
  OA: "var(--cat-purple)",
  Interview: "var(--amber)",
  Offer: "var(--green)",
  Ghosted: "var(--ink-faint)",
  Rejected: "var(--cat-coral)",
};

/** Every application by stage, each with the one thing it needs next. */
export function PipelineList({
  applications,
  hasResume,
  nowIso,
}: {
  applications: Application[];
  hasResume: boolean;
  nowIso: string;
}) {
  const filterId = useId();
  const [query, setQuery] = useState("");
  const [hideClosed, setHideClosed] = useState(false);
  const now = new Date(nowIso);
  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);

  const closedCount = applications.filter((a) => CLOSED_STATUSES.has(a.status)).length;
  const filtered = applications.filter(
    (a) =>
      !(hideClosed && CLOSED_STATUSES.has(a.status)) &&
      (matches(a.company) || matches(a.role) || matches(STATUS_LABEL[a.status])),
  );
  const byStatus = groupByStatus(filtered);

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <label className="sr-only" htmlFor={filterId}>
            Filter applications
          </label>
          <input
            id={filterId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by company or role…"
            className="field field-pill w-64 text-sm sm:w-72"
          />
          {closedCount > 0 && (
            <button
              type="button"
              role="switch"
              aria-checked={hideClosed}
              onClick={() => setHideClosed((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-ink-muted hover:text-ink"
            >
              <span className="switch-control" data-checked={hideClosed ? "true" : "false"} aria-hidden>
                <span className="switch-thumb" />
              </span>
              <span className="font-display font-medium">
                Hide closed <span className="tabular text-ink-faint">({closedCount})</span>
              </span>
            </button>
          )}
        </div>
        {(needle || hideClosed) && (
          <p className="pill tabular">
            Showing {filtered.length} of {applications.length}
          </p>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="card-glass mt-6 p-8 text-center">
          <p className="text-ink-muted">No applications match.</p>
        </div>
      ) : (
        <div className="mt-6 space-y-5">
          {STATUSES.filter((s) => byStatus.get(s)!.length > 0).map((s) => (
            <StageGroup key={s} status={s} rows={byStatus.get(s)!} hasResume={hasResume} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

function StageGroup({
  status,
  rows,
  hasResume,
  now,
}: {
  status: ApplicationStatus;
  rows: Application[];
  hasResume: boolean;
  now: Date;
}) {
  const closed = CLOSED_STATUSES.has(status);
  const headingId = `stage-${status}`;
  return (
    <section
      aria-labelledby={headingId}
      className={`card-glass p-5 sm:p-6 ${status === "Offer" ? "card-glass-accent" : ""} ${
        closed ? "opacity-85" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-3 pb-3">
        <h2 id={headingId} className="heading-section flex scroll-mt-6 items-center gap-2.5">
          <span
            aria-hidden
            className="size-2.5 rounded-full"
            style={{ background: STAGE_DOT[status] }}
          />
          {STATUS_LABEL[status]}
        </h2>
        <span className="pill tabular">{rows.length}</span>
      </div>
      <table className="w-full table-fixed border-collapse text-left">
        <colgroup>
          <col />
          <col className="hidden w-28 xl:table-column" />
          <col className="hidden w-48 lg:table-column" />
          <col className="w-40" />
        </colgroup>
        <thead className="sr-only lg:not-sr-only">
          <tr className="border-y border-hair-soft text-xs font-semibold uppercase tracking-[0.06em] text-ink-faint">
            <th scope="col" className="py-2.5 pr-4 font-display">
              Company and role
            </th>
            <th scope="col" className="hidden py-2.5 pr-4 font-display xl:table-cell">
              Applied
            </th>
            <th scope="col" className="hidden py-2.5 pr-4 font-display lg:table-cell">
              Next step
            </th>
            <th scope="col" className="py-2.5 font-display">
              Stage
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hair-soft">
          {rows.map((a) => {
            const next = nextStep(a, hasResume, now);
            const step = next.step !== "closed" && (
              <Link
                href={next.href}
                className={`inline-flex items-center font-display text-xs font-semibold no-underline hover:underline ${
                  next.late
                    ? "pill pill-red"
                    : next.step === "wait"
                      ? "text-ink-muted"
                      : "text-brand-lift"
                }`}
              >
                {next.label}
              </Link>
            );
            return (
              <tr key={a.id} className="align-middle transition-colors hover:bg-well/25">
                <td className="min-w-0 break-words py-3.5 pr-4">
                  <Link
                    href={`/applications/${a.id}`}
                    className="font-display text-[0.95rem] font-semibold text-ink no-underline hover:underline"
                  >
                    {a.company}
                  </Link>
                  <div className="mt-0.5 text-sm text-ink-muted">{a.role}</div>
                  {step && <div className="mt-1.5 lg:hidden">{step}</div>}
                </td>
                <td className="hidden py-3.5 pr-4 text-sm tabular xl:table-cell">
                  {a.applied_at ? (
                    <span className="text-ink-muted" title={formatDate(a.applied_at, now)}>
                      {relativeDays(a.applied_at, now)}
                    </span>
                  ) : (
                    <span className="text-ink-faint">Not yet</span>
                  )}
                </td>
                <td className="hidden py-3.5 pr-4 lg:table-cell">{step}</td>
                <td className="py-3.5">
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
