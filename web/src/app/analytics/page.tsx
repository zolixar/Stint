import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { FUNNEL_STEPS, percent, resultOf, resumeLabel } from "@/lib/analytics";
import { api, unwrap } from "@/lib/api/client";
import type { Analytics } from "@/lib/api/types";
import { formatDate, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Analytics" };

const RANGES = [
  { days: null, label: "All time" },
  { days: 90, label: "Last 90 days" },
  { days: 30, label: "Last 30 days" },
];

const FUNNEL_COLORS: Record<(typeof FUNNEL_STEPS)[number]["key"], string> = {
  sent: "var(--cat-blue)",
  replied: "var(--cat-teal)",
  advanced: "var(--cat-purple)",
  interviewed: "var(--amber)",
  offers: "var(--green)",
};

export default function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  return (
    <div className="max-w-5xl">
      <PageHeader title="Analytics">How many applications got an answer, and which resume they had.</PageHeader>
      <Suspense fallback={<p className="mt-8 text-sm text-ink-muted">Counting applications…</p>}>
        <AnalyticsView searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function AnalyticsView({
  searchParams,
}: {
  searchParams: PageProps<"/analytics">["searchParams"];
}) {
  await connection();
  const requested = Number((await searchParams).days);
  const days = RANGES.find((r) => r.days === requested)?.days ?? null;
  const data = await unwrap(
    api.GET("/api/analytics", { params: { query: days ? { days } : {} } }),
  );

  return (
    <>
      <nav aria-label="Period" className="mt-6">
        <div className="seg-track">
          {RANGES.map((r) => (
            <Link
              key={r.label}
              href={r.days ? `/analytics?days=${r.days}` : "/analytics"}
              aria-current={r.days === days ? "true" : undefined}
              className="seg-item"
            >
              {r.label}
            </Link>
          ))}
        </div>
      </nav>
      {data.funnel.sent === 0 ? (
        <div className="card-glass mt-8 p-8 text-center">
          <p className="mx-auto max-w-prose text-ink-muted">
            {days
              ? `You sent no applications in the last ${days} days.`
              : "Nothing to count yet. It starts when you mark your first application as applied."}
          </p>
        </div>
      ) : (
        <div className="mt-7 space-y-6">
          <Summary data={data} />
          <FunnelBars data={data} />
          <ByResume data={data} />
          <Weeks data={data} />
          <Behind data={data} />
        </div>
      )}
    </>
  );
}

function Summary({ data }: { data: Analytics }) {
  const { funnel, waiting, no_reply, median_days_to_reply: wait } = data;
  const share = percent(funnel.replied, funnel.sent);
  const roundedWait = wait !== null ? Math.round(wait) : null;
  const waitPhrase =
    roundedWait === null
      ? null
      : `${data.reply_times_known === 1 ? "The reply" : "Half of the replies"} came ${
          roundedWait === 0 ? "the same day" : `within ${plural(roundedWait, "day")}`
        }${
          data.reply_times_known < funnel.replied
            ? ` (the date is known for ${data.reply_times_known} of ${funnel.replied})`
            : ""
        }.`;
  const sentences = [
    waiting > 0 &&
      `${waiting} ${waiting === 1 ? "is" : "are"} still waiting, less than ${data.reply_window_days} days after you applied.`,
    no_reply > 0 && `${no_reply} ${no_reply === 1 ? "has" : "have"} had no reply.`,
    waitPhrase,
  ].filter(Boolean);

  return (
    <section aria-label="Overview" className="card-glass p-6">
      <div className="grid gap-6 sm:grid-cols-3">
        <div>
          <p className="eyebrow">Reply rate</p>
          <p className="mt-1.5 font-display text-3xl font-bold tracking-[-0.03em] text-brand tabular">
            {share ?? `${funnel.replied}/${funnel.sent}`}
          </p>
          <p className="mt-1 text-xs text-ink-muted tabular">
            {funnel.replied} of {plural(funnel.sent, "application")} replied
          </p>
        </div>
        <div>
          <p className="eyebrow">Median wait</p>
          <p className="mt-1.5 font-display text-3xl font-bold tracking-[-0.03em] text-gold tabular">
            {roundedWait === null ? "—" : roundedWait === 0 ? "Same day" : plural(roundedWait, "day")}
          </p>
          <p className="mt-1 text-xs text-ink-muted">Until first response</p>
        </div>
        <div>
          <p className="eyebrow">Open / silent</p>
          <p className="mt-1.5 font-display text-3xl font-bold tracking-[-0.03em] text-ink tabular">
            {waiting} <span className="text-lg font-medium text-ink-faint">/ {no_reply}</span>
          </p>
          <p className="mt-1 text-xs text-ink-muted">Waiting vs. no reply</p>
        </div>
      </div>
      {sentences.length > 0 && (
        <p className="mt-5 border-t border-hair-soft pt-4 text-sm text-ink-muted">{sentences.join(" ")}</p>
      )}
    </section>
  );
}

function FunnelBars({ data }: { data: Analytics }) {
  const { funnel } = data;
  return (
    <section aria-labelledby="funnel" className="card-glass p-6">
      <h2 id="funnel" className="heading-section">
        How far they got
      </h2>
      <p className="mt-1 max-w-prose text-sm text-ink-muted">
        Each application counts at every stage it reached, even if it was rejected later.
      </p>
      <dl className="mt-5 space-y-4">
        {FUNNEL_STEPS.map(({ key, label, detail }) => {
          const n = funnel[key];
          const share = key === "sent" ? null : percent(n, funnel.sent);
          const pct = funnel.sent > 0 ? (n / funnel.sent) * 100 : 0;
          return (
            <div key={key} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <dt className="font-display font-semibold text-ink">
                  {label}
                  {detail && <span className="ml-2 font-sans text-xs font-normal text-ink-muted">{detail}</span>}
                </dt>
                <dd className="font-display text-sm tabular">
                  <strong className="font-bold text-ink">{n}</strong>
                  {share && <span className="ml-1.5 text-xs text-ink-muted">{share}</span>}
                </dd>
              </div>
              <div className="progress-track">
                <span
                  aria-hidden
                  className="progress-fill"
                  style={{
                    width: `${n > 0 ? Math.max(pct, 2) : 1.5}%`,
                    background: FUNNEL_COLORS[key],
                    opacity: n > 0 ? 1 : 0.35,
                  }}
                />
              </div>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function ByResume({ data }: { data: Analytics }) {
  const groups = data.by_resume;
  const small = groups.length > 1 && groups.some((g) => g.funnel.sent < 10);
  return (
    <section aria-labelledby="by-resume" className="card-glass p-6">
      <h2 id="by-resume" className="heading-section">
        By resume sent
      </h2>
      {small && (
        <p className="mt-1 max-w-prose text-sm text-ink-muted">
          Some rows have fewer than 10 applications, so a difference between them may be chance.
        </p>
      )}
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hair text-xs uppercase tracking-[0.06em] text-ink-faint">
              <th scope="col" className="whitespace-nowrap py-2.5 pr-4 font-display font-semibold">
                Resume
              </th>
              {FUNNEL_STEPS.map((s) => (
                <th key={s.key} scope="col" className="whitespace-nowrap py-2.5 pl-5 text-right font-display font-semibold">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-hair-soft">
            {groups.map((g) => (
              <tr key={`${g.master_id}-${g.kind}`}>
                <th scope="row" className="py-3 pr-4 font-display font-semibold text-ink">
                  {resumeLabel(g)}
                </th>
                {FUNNEL_STEPS.map(({ key }) => {
                  const share = key === "sent" ? null : percent(g.funnel[key], g.funnel.sent);
                  return (
                    <td key={key} className="whitespace-nowrap py-3 pl-4 text-right tabular">
                      <span className="font-semibold text-ink">{g.funnel[key]}</span>
                      {share && <span className="ml-1.5 text-xs text-ink-muted">{share}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const PLOT_PX = 120;

function Weeks({ data }: { data: Analytics }) {
  const { weeks } = data;
  if (weeks.length === 0) return null;
  const max = Math.max(1, ...weeks.map((w) => w.sent));
  const shown = weeks.reduce((sum, w) => sum + w.sent, 0);
  const every = Math.max(1, Math.ceil(weeks.length / 6));
  return (
    <section aria-labelledby="weeks" className="card-glass p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="weeks" className="heading-section">
            Sent each week
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Weeks start on Monday.
            {shown < data.funnel.sent && ` Only the latest ${weeks.length} weeks are shown.`}
          </p>
        </div>
        <ul aria-label="Key" className="flex gap-4 text-xs font-medium text-ink-muted">
          <li className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-brand" /> Got a reply
          </li>
          <li className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-well-hover" /> No reply so far
          </li>
        </ul>
      </div>
      {/* Generous headroom below the legend so 3-line tooltips never clip against overflow-x-auto. */}
      <div className="mt-2 max-w-3xl overflow-x-auto pt-24">
        <ol className="flex min-w-[26rem] border-b border-hair">
          {weeks.map((w, idx) => {
            const label = formatDate(`${w.starts_on}T00:00`);
            const silent = w.sent - w.replied;
            const bar = (n: number) => ({ height: `${(n / max) * PLOT_PX}px` });
            const alignTip =
              idx === 0
                ? "left-0"
                : idx === weeks.length - 1
                  ? "right-0"
                  : "left-1/2 -translate-x-1/2";
            return (
              <li
                key={w.starts_on}
                tabIndex={0}
                aria-label={`Week of ${label}: ${w.sent} sent, ${w.replied} got a reply`}
                className="group relative flex min-w-0 flex-1 flex-col items-center justify-end rounded-t-[8px] transition-colors hover:bg-well/40"
                style={{ height: PLOT_PX + 26 }}
              >
                {w.sent > 0 && <span className="mb-1 font-display text-xs font-semibold text-ink-muted tabular">{w.sent}</span>}
                <span className="flex w-full max-w-7 flex-col gap-0.5 px-0.5">
                  {silent > 0 && (
                    <span className="block rounded-t-[6px] bg-well-hover" style={bar(silent)} />
                  )}
                  {w.replied > 0 && (
                    <span
                      className={`block bg-brand ${silent === 0 ? "rounded-t-[6px]" : ""}`}
                      style={bar(w.replied)}
                    />
                  )}
                </span>
                <span
                  role="presentation"
                  className={`pointer-events-none absolute bottom-full z-10 mb-2 hidden whitespace-nowrap rounded-[12px] border border-hair bg-raised px-3 py-2 text-xs shadow-[var(--shadow-lift)] group-hover:block group-focus:block ${alignTip}`}
                >
                  <span className="block font-display font-semibold text-ink-muted">Week of {label}</span>
                  <span className="mt-0.5 block tabular text-ink">
                    <strong>{w.sent}</strong> sent
                  </span>
                  <span className="block tabular text-brand-lift">
                    <strong>{w.replied}</strong> got a reply
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        <div aria-hidden className="flex min-w-[26rem] text-xs text-ink-faint tabular">
          {weeks.map((w, i) => (
            <span key={w.starts_on} className="flex min-w-0 flex-1 justify-center whitespace-nowrap pt-2">
              {(weeks.length - 1 - i) % every === 0 && formatDate(`${w.starts_on}T00:00`)}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function Behind({ data }: { data: Analytics }) {
  return (
    <section aria-labelledby="behind" className="card-glass p-6">
      <h2 id="behind" className="heading-section">
        The applications behind these numbers
      </h2>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hair text-xs uppercase tracking-[0.06em] text-ink-faint">
              <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Company and role</th>
              <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Sent</th>
              <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Result</th>
              <th scope="col" className="py-2.5 pr-4 font-display font-semibold">First reply</th>
              <th scope="col" className="py-2.5 font-display font-semibold">Resume</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hair-soft">
            {data.applications.map((a) => (
              <tr key={a.application_id} className="align-top">
                <td className="py-3 pr-4">
                  <Link
                    href={`/applications/${a.application_id}`}
                    className="font-display font-semibold text-ink no-underline hover:underline"
                  >
                    {a.company}
                  </Link>
                  <div className="text-xs text-ink-muted">{a.role}</div>
                </td>
                <td className="whitespace-nowrap py-3 pr-4 tabular text-ink-muted">{formatDate(a.applied_at)}</td>
                <td className="py-3 pr-4 text-ink">{resultOf(a, data.reply_window_days)}</td>
                <td className="whitespace-nowrap py-3 pr-4 tabular">
                  {a.days_to_reply !== null ? (
                    <span className="text-brand-lift">
                      {a.days_to_reply === 0 ? "Same day" : `After ${plural(a.days_to_reply, "day")}`}
                    </span>
                  ) : (
                    <span className="text-ink-faint">
                      {a.outcome === "replied" ? "Date unknown" : "None"}
                    </span>
                  )}
                </td>
                <td className="py-3">
                  {a.version_id !== null ? (
                    <Link href={`/versions/${a.version_id}`} className="font-medium text-blue-pencil hover:underline">
                      Open it
                    </Link>
                  ) : (
                    <span className="text-ink-faint">None in Stint</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
