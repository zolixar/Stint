import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { EnergyBar, GlassRing } from "@/components/charts";
import { PageHeader } from "@/components/page-header";
import { FUNNEL_STEPS, SHOWN, percent, resultOf, resumeLabel, toShown, type Shown } from "@/lib/analytics";
import { api, unwrap } from "@/lib/api/client";
import type { Analytics } from "@/lib/api/types";
import { formatDate, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Analytics" };

const RANGES = [
  { days: null, label: "All time" },
  { days: 90, label: "Last 90 days" },
  { days: 30, label: "Last 30 days" },
];

const TITLE = "Analytics";
const LEDE = "How many applications got an answer, and which resume is linked to them.";

export default function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  return (
    <div className="max-w-5xl">
      <Suspense
        fallback={
          <>
            <PageHeader title={TITLE}>{LEDE}</PageHeader>
            <p className="mt-8 text-sm text-ink-muted">Counting applications…</p>
          </>
        }
      >
        <AnalyticsView searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const address = (days: number | null, show?: Shown) => {
  const query = new URLSearchParams();
  if (days) query.set("days", String(days));
  if (show) query.set("show", show);
  const text = query.toString();
  return `/analytics${text ? `?${text}` : ""}${show ? "#behind" : ""}`;
};

async function AnalyticsView({
  searchParams,
}: {
  searchParams: PageProps<"/analytics">["searchParams"];
}) {
  await connection();
  const query = await searchParams;
  const requested = Number(query.days);
  const days = RANGES.find((r) => r.days === requested)?.days ?? null;
  const show = toShown(query.show);
  const data = await unwrap(
    api.GET("/api/analytics", { params: { query: days ? { days } : {} } }),
  );

  return (
    <>
      <PageHeader
        title={TITLE}
        actions={
          <nav aria-label="Period" className="segmented">
            {RANGES.map((r) => (
              <Link
                key={r.label}
                href={address(r.days)}
                aria-current={r.days === days ? "page" : undefined}
              >
                {r.label}
              </Link>
            ))}
          </nav>
        }
      >
        {LEDE}
      </PageHeader>
      {data.funnel.sent === 0 ? (
        <div className="card mt-6 p-8 text-center">
          <p className="mx-auto max-w-prose text-ink-muted">
            {days
              ? `You sent no applications in the last ${days} days.`
              : "Nothing to count yet. It starts when you mark your first application as applied."}
          </p>
        </div>
      ) : (
        <div className="mt-6 space-y-5">
          {data.sample_applications > 0 && (
            <p className="text-sm text-ink">
              <strong className="font-semibold">
                {data.sample_applications === data.funnel.sent
                  ? "These are all sample applications."
                  : `Includes ${plural(data.sample_applications, "sample application")} of ${data.funnel.sent}.`}
              </strong>{" "}
              <span className="text-ink-muted">The numbers aren&apos;t your own results until you remove them.</span>
            </p>
          )}
          <Summary data={data} days={days} />
          <FunnelBars data={data} days={days} />
          <ByResume data={data} />
          <Weeks data={data} />
          <Behind data={data} days={days} show={show} />
        </div>
      )}
    </>
  );
}

function Summary({ data, days }: { data: Analytics; days: number | null }) {
  const { funnel, waiting, no_reply, median_days_to_reply: wait } = data;
  const share = percent(funnel.replied, funnel.sent);
  const roundedWait = wait !== null ? Math.round(wait) : null;
  const known = data.reply_times_known;
  const count = (n: number, show: Shown, label: string) => (
    <div>
      <p className="group-label">{label}</p>
      <p className="figure mt-2">
        {n > 0 ? (
          <Link href={address(days, show)} className="link">
            {n}
          </Link>
        ) : (
          n
        )}
      </p>
    </div>
  );

  return (
    <section aria-label="Overview" className="card p-5 sm:p-6">
      <div className="grid grid-cols-2 items-center gap-6 lg:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <div className="col-span-2 flex items-center gap-4 lg:col-span-1">
          <GlassRing share={funnel.replied / funnel.sent}>{share ?? `${funnel.replied}/${funnel.sent}`}</GlassRing>
          <div>
            <p className="group-label">Reply rate</p>
            <p className="mt-1 max-w-[10rem] text-sm text-ink-muted tabular">
              <Link href={address(days, "replied")} className="link">
                {funnel.replied} of {plural(funnel.sent, "application")}
              </Link>{" "}
              received a reply
            </p>
          </div>
        </div>
        {count(waiting, "waiting", "Waiting for a reply")}
        {count(no_reply, "no_reply", "No reply")}
        <div>
          <p className="group-label">Median wait</p>
          <p className="figure mt-2">
            {roundedWait === null ? "—" : roundedWait === 0 ? "Same day" : plural(roundedWait, "day")}
          </p>
        </div>
      </div>
      <p className="mt-5 border-t border-hairline pt-4 text-sm text-ink-muted tabular">
        An application counts as no reply {data.reply_window_days} days after you applied, or as soon as you move it to
        No reply yourself.
        {roundedWait !== null &&
          known < funnel.replied &&
          ` The wait is known for ${known} of ${plural(funnel.replied, "reply", "replies")}.`}
      </p>
    </section>
  );
}

function FunnelBars({ data, days }: { data: Analytics; days: number | null }) {
  const { funnel } = data;
  return (
    <section aria-labelledby="funnel" className="card p-5 sm:p-6">
      <h2 id="funnel" className="title-card">
        How far they got
      </h2>
      <p className="mt-1 max-w-prose text-sm text-ink-muted">
        Each application counts at every stage it reached, even if it was rejected later.
      </p>
      <dl className="mt-5 space-y-4">
        {FUNNEL_STEPS.map(({ key, label, detail }) => {
          const n = funnel[key];
          const show = toShown(key);
          const share = key === "sent" ? null : percent(n, funnel.sent);
          return (
            <div key={key} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <dt className="font-semibold text-ink">
                  {show && n > 0 ? (
                    <Link href={address(days, show)} className="link">
                      {label}
                    </Link>
                  ) : (
                    label
                  )}
                  {detail && <span className="ml-2 font-sans text-xs font-normal text-ink-muted">{detail}</span>}
                </dt>
                <dd className="text-sm tabular">
                  <strong className="font-semibold text-ink">{n}</strong>
                  {share && <span className="ml-1.5 text-xs text-ink-muted">{share}</span>}
                </dd>
              </div>
              <EnergyBar share={n / funnel.sent} color="var(--sig-metric)" />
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
    <section aria-labelledby="by-resume" className="card p-5 sm:p-6">
      <h2 id="by-resume" className="title-card">
        By linked resume
      </h2>
      <p className="mt-1 max-w-prose text-sm text-ink-muted">
        Stint links an application to the latest version made for it that has a PDF or,
        without one, to the latest draft. It doesn&apos;t know which file you
        sent.
        {small && " Some rows have fewer than 10 applications, so a difference between them may be chance."}
      </p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hairline text-label text-ink-muted">
              <th scope="col" className="whitespace-nowrap py-2.5 pr-4 font-medium">
                Resume
              </th>
              {FUNNEL_STEPS.map((s) => (
                <th key={s.key} scope="col" className="whitespace-nowrap py-2.5 pl-5 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {groups.map((g) => (
              <tr key={`${g.master_id}-${g.kind}`}>
                <th scope="row" className="py-3 pr-4 font-semibold text-ink">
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
    <section aria-labelledby="weeks" className="card p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="weeks" className="title-card">
            Sent each week
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Weeks start on Monday.
            {shown < data.funnel.sent &&
              ` Only the latest ${weeks.length} weeks are shown, with ${shown} of ${data.funnel.sent} applications.`}
          </p>
        </div>
        <ul aria-label="Key" className="flex gap-4 text-xs font-medium text-ink-muted">
          <li className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-[3px] bar-reply" /> Got a reply
          </li>
          <li className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-[3px] bar-silent" /> No reply so far
          </li>
        </ul>
      </div>
      {/* Generous headroom below the legend so 3-line tooltips never clip against overflow-x-auto. */}
      <div className="mt-2 max-w-3xl overflow-x-auto pt-24">
        <ol className="flex min-w-[26rem] border-b border-hairline">
          {weeks.map((w, idx) => {
            const label = formatDate(`${w.starts_on}T00:00`);
            const silent = w.sent - w.replied;
            // One of many would be thinner than its rounded corners.
            const bar = (n: number) => ({ height: `${Math.max(4, (n / max) * PLOT_PX)}px` });
            // Wider than a column, so the two at each end would be cut off by the edge.
            const edge = weeks.length > 3 ? 1 : 0;
            const alignTip =
              idx <= edge ? "left-0" : idx >= weeks.length - 1 - edge ? "right-0" : "left-1/2 -translate-x-1/2";
            return (
              <li
                key={w.starts_on}
                tabIndex={0}
                aria-label={`Week of ${label}: ${w.sent} sent, ${w.replied} got a reply`}
                className="group relative flex min-w-0 flex-1 flex-col items-center justify-end rounded-t-[8px] hover:bg-tint"
                style={{ height: PLOT_PX + 26 }}
              >
                {w.sent > 0 && <span className="mb-1 text-xs font-semibold text-ink-muted tabular">{w.sent}</span>}
                <span className="flex w-full max-w-7 flex-col gap-0.5 px-0.5">
                  {silent > 0 && (
                    <span className="block rounded-[5px] bar-silent" style={bar(silent)} />
                  )}
                  {w.replied > 0 && (
                    <span
                      className="block rounded-[5px] bar-reply"
                      style={bar(w.replied)}
                    />
                  )}
                </span>
                <span
                  role="presentation"
                  className={`pointer-events-none absolute bottom-full z-10 mb-2 hidden whitespace-nowrap glass-panel rounded-row px-3 py-2 text-xs group-hover:block group-focus:block ${alignTip}`}
                >
                  <span className="block font-semibold text-ink-muted">Week of {label}</span>
                  <span className="mt-0.5 block tabular text-ink">
                    <strong>{w.sent}</strong> sent
                  </span>
                  <span className="block tabular text-ink">
                    <strong>{w.replied}</strong> got a reply
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        <div aria-hidden className="flex min-w-[26rem] text-xs text-ink-muted tabular">
          {weeks.map((w, i) => (
            <span key={w.starts_on} className="flex min-w-0 flex-1 justify-center whitespace-nowrap pt-2">
              {(weeks.length - 1 - i) % every === 0 && formatDate(`${w.starts_on}T00:00`)}
            </span>
          ))}
        </div>
      </div>
      <details className="mt-4 text-sm">
        <summary className="w-fit cursor-pointer font-medium">The same as numbers</summary>
        <table className="mt-2 w-full max-w-md border-collapse text-left tabular">
          <thead>
            <tr className="border-b border-hairline text-label text-ink-muted">
              <th scope="col" className="py-2 pr-4">Week of</th>
              <th scope="col" className="py-2 pr-4 text-right">Sent</th>
              <th scope="col" className="py-2 text-right">Got a reply</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {weeks.map((w) => (
              <tr key={w.starts_on}>
                <th scope="row" className="py-2 pr-4 font-normal text-ink">{formatDate(`${w.starts_on}T00:00`)}</th>
                <td className="py-2 pr-4 text-right">{w.sent}</td>
                <td className="py-2 text-right">{w.replied}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

function Behind({ data, days, show }: { data: Analytics; days: number | null; show: Shown | null }) {
  const rows = show ? data.applications.filter(SHOWN[show].has) : data.applications;
  return (
    <section aria-labelledby="behind" className="card scroll-mt-6 p-5 sm:p-6">
      <h2 id="behind" className="title-card">
        The applications behind these numbers
      </h2>
      {show && (
        <p role="status" className="mt-2 flex flex-wrap items-center gap-3 text-sm text-ink tabular">
          Showing {plural(rows.length, "application")} {SHOWN[show].label}.
          <Link href={`${address(days)}#behind`} scroll={false} className="capsule">
            Clear
          </Link>
        </p>
      )}
      <div className="mt-4 overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hairline text-label text-ink-muted">
              <th scope="col" className="py-2.5 pr-4 font-medium">Company and role</th>
              <th scope="col" className="py-2.5 pr-4 font-medium">Sent</th>
              <th scope="col" className="py-2.5 pr-4 font-medium">Result</th>
              <th scope="col" className="py-2.5 pr-4 font-medium">First reply</th>
              <th scope="col" className="py-2.5 font-medium">Resume</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {rows.map((a) => (
              <tr key={a.application_id} className="align-top">
                <td className="py-3 pr-4">
                  <Link
                    href={`/applications/${a.application_id}`}
                    className="font-semibold text-ink no-underline hover:underline"
                  >
                    {a.company}
                  </Link>
                  <div className="text-xs text-ink-muted">
                    {a.role}
                    {a.sample && " · Sample"}
                  </div>
                </td>
                <td className="whitespace-nowrap py-3 pr-4 tabular text-ink-muted">{formatDate(a.applied_at)}</td>
                <td className="py-3 pr-4 text-ink">{resultOf(a, data.reply_window_days)}</td>
                <td className="whitespace-nowrap py-3 pr-4 tabular">
                  {a.days_to_reply !== null ? (
                    <span className="text-ink">
                      {a.days_to_reply === 0 ? "Same day" : `After ${plural(a.days_to_reply, "day")}`}
                    </span>
                  ) : (
                    <span className="text-ink-muted">
                      {a.outcome === "replied" ? "Date unknown" : "None"}
                    </span>
                  )}
                </td>
                <td className="py-3">
                  {a.version_id !== null ? (
                    <Link href={`/versions/${a.version_id}`} className="link">
                      Linked version
                    </Link>
                  ) : (
                    <span className="text-ink-muted">None in Stint</span>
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
