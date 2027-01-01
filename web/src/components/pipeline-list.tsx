"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { setApplicationStatus } from "@/app/actions";
import { Mark } from "@/components/chip";
import { StatusSelect } from "@/components/forms";
import {
  CLOSED_STATUSES,
  STAGE_COLOR,
  STATUS_LABEL,
  STATUSES,
  groupByStatus,
  type Application,
  type ApplicationStatus,
} from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { nextStep } from "@/lib/next-step";

type Filter = { query: string; hideClosed: boolean; stage: ApplicationStatus | null };
const ALL: Filter = { query: "", hideClosed: false, stage: null };

/** What the list was narrowed to, for when you come back to it. Only in memory: it can name a company. */
let kept = ALL;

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
  const list = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState(() => (typeof window === "undefined" ? ALL : kept));
  const [moved, setMoved] = useState<{ id: number; text: string } | null>(null);
  const narrow = (change: Partial<Filter>) => {
    kept = { ...filter, ...change };
    setFilter(kept);
  };

  const now = new Date(nowIso);
  const needle = filter.query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const closedCount = applications.filter((a) => CLOSED_STATUSES.has(a.status)).length;
  // The counts say what choosing a stage would show, so they follow everything but the stage.
  const counted = groupByStatus(
    applications.filter(
      (a) =>
        !(filter.hideClosed && CLOSED_STATUSES.has(a.status)) &&
        (matches(a.company) || matches(a.role) || matches(STATUS_LABEL[a.status])),
    ),
  );
  const stages = STATUSES.filter((s) => !(filter.hideClosed && CLOSED_STATUSES.has(s)));
  const shown = stages.filter((s) => counted.get(s)!.length > 0 && (filter.stage ?? s) === s);
  const total = shown.reduce((n, s) => n + counted.get(s)!.length, 0);
  const narrowed = needle !== "" || filter.hideClosed || filter.stage !== null;

  // A job that changes stage moves to another group, which would lose the place of the keyboard.
  useEffect(() => {
    if (moved) list.current?.querySelector<HTMLSelectElement>(`[data-job="${moved.id}"] select`)?.focus();
  }, [moved]);

  return (
    <div ref={list} className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-56">
          <label className="sr-only" htmlFor={filterId}>
            Filter applications
          </label>
          <input
            id={filterId}
            type="search"
            value={filter.query}
            onChange={(e) => narrow({ query: e.target.value })}
            placeholder="Filter by company or role…"
            className="search-field w-full max-w-80"
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {closedCount > 0 && (
            <button
              type="button"
              role="switch"
              aria-checked={filter.hideClosed}
              onClick={() =>
                narrow({
                  hideClosed: !filter.hideClosed,
                  ...(filter.stage && CLOSED_STATUSES.has(filter.stage) && { stage: null }),
                })
              }
              className="inline-flex min-h-8.5 cursor-pointer items-center gap-2.5 text-sm text-ink-muted hover:text-ink pointer-coarse:min-h-11"
            >
              <span className="switch" aria-hidden />
              <span className="font-medium">
                Hide closed <span className="tabular">({closedCount})</span>
              </span>
            </button>
          )}
          {narrowed && (
            <button type="button" className="capsule" onClick={() => narrow(ALL)}>
              Clear filters
            </button>
          )}
        </div>
      </div>

      <div role="group" aria-label="Show one stage" className="mt-3 flex flex-wrap gap-1.5">
        {stages.map((s) => {
          const count = counted.get(s)!.length;
          const chosen = filter.stage === s;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={chosen}
              disabled={count === 0 && !chosen}
              onClick={() => narrow({ stage: chosen ? null : s })}
              className={`capsule tabular ${chosen ? "bg-selection ring-1 ring-control" : ""}`}
            >
              <span aria-hidden className="stage-dot size-2 rounded-full" style={{ background: STAGE_COLOR[s] }} />
              {STATUS_LABEL[s]} <span className="text-ink-muted">{count}</span>
            </button>
          );
        })}
      </div>

      <p role="status" className="sr-only">
        {moved ? moved.text : narrowed ? `Showing ${total} of ${applications.length}` : ""}
      </p>

      {total === 0 ? (
        <div className="card mt-4 p-8 text-center">
          <p className="text-ink-muted">No applications match.</p>
          <button type="button" className="btn mt-4" onClick={() => narrow(ALL)}>
            Clear filters
          </button>
        </div>
      ) : (
        <div className="card @container mt-4 px-5 pb-2">
          {shown.map((s) => (
            <section key={s} aria-labelledby={`stage-${s}`} className="border-t border-hairline first:border-0">
              <h2 id={`stage-${s}`} className="group-label flex items-center gap-2 pt-4 pb-1 tabular">
                <span aria-hidden className="stage-dot size-2 rounded-full" style={{ background: STAGE_COLOR[s] }} />
                {STATUS_LABEL[s]}
                <span className="font-medium">{counted.get(s)!.length}</span>
              </h2>
              <ul className="divide-y divide-hairline">
                {counted.get(s)!.map((a) => (
                  <Row
                    key={a.id}
                    application={a}
                    hasResume={hasResume}
                    now={now}
                    onMoved={(to) => setMoved({ id: a.id, text: `${a.company}, ${a.role}: now ${STATUS_LABEL[to]}` })}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function Row({
  application: a,
  hasResume,
  now,
  onMoved,
}: {
  application: Application;
  hasResume: boolean;
  now: Date;
  onMoved: (to: ApplicationStatus) => void;
}) {
  const next = nextStep(a, hasResume, now);
  return (
    <li
      data-job={a.id}
      className="grid items-center gap-x-5 gap-y-1.5 py-3 @2xl:grid-cols-[minmax(0,1fr)_12rem_6.5rem_11rem]"
    >
      <div className="min-w-0 break-words">
        <Link href={`/applications/${a.id}`} className="hit text-base font-semibold text-ink no-underline hover:underline">
          {a.company}
        </Link>
        <p className="text-sm text-ink-muted">
          {a.role}
          {a.sample && " · Sample"}
        </p>
      </div>
      <div className="contents @max-2xl:grid @max-2xl:grid-cols-[minmax(0,1fr)_auto] @max-2xl:items-center @max-2xl:gap-x-4 @max-2xl:gap-y-1.5">
        <p className="text-sm">
          {next.step !== "closed" && (
            <Link
              href={next.href}
              className={`link hit inline-flex items-center gap-1 ${
                next.late ? "font-semibold" : next.step === "wait" ? "text-ink-muted" : "font-medium"
              }`}
            >
              {next.late && <Mark name="attention" />}
              {next.label}
            </Link>
          )}
        </p>
        <p className="text-sm text-ink-muted tabular @max-2xl:order-last @max-2xl:col-span-2 @max-2xl:text-xs">
          {a.applied_at ? (
            <>
              <span className="@2xl:sr-only">Applied </span>
              {formatDate(a.applied_at, now)}
            </>
          ) : (
            "Not applied"
          )}
        </p>
        <StatusSelect
          applicationId={a.id}
          value={a.status}
          action={setApplicationStatus}
          label={`Stage for ${a.company}, ${a.role}`}
          onSaved={onMoved}
        />
      </div>
    </li>
  );
}
