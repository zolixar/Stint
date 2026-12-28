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

export default function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  return (
    <div className="max-w-5xl">
      <PageHeader title="Analytics">How many applications got an answer, and which resume they had.</PageHeader>
      <Suspense fallback={<p className="mt-8 text-graphite">Counting applications…</p>}>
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
      <nav aria-label="Period" className="mt-4 flex gap-5 text-sm">
        {RANGES.map((r) => (
          <Link
            key={r.label}
            href={r.days ? `/analytics?days=${r.days}` : "/analytics"}
            aria-current={r.days === days ? "true" : undefined}
            className={
              r.days === days
                ? "font-semibold text-ink underline decoration-2 underline-offset-[6px]"
                : "text-graphite no-underline hover:text-ink"
            }
          >
            {r.label}
          </Link>
        ))}
      </nav>
      {data.funnel.sent === 0 ? (
        <p className="mt-10 max-w-prose text-graphite">
          {days
            ? `You sent no applications in the last ${days} days.`
            : "Nothing to count yet. It starts when you mark your first application as applied."}
        </p>
      ) : (
        <>
          <Summary data={data} />
          <FunnelBars data={data} />
          <ByResume data={data} />
          <Weeks data={data} />
          <Behind data={data} />
        </>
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
    <div className="mt-8 max-w-prose">
      <p className="text-xl font-semibold">
        {funnel.replied} of {plural(funnel.sent, "application")} got a reply
        {share && `, or ${share}`}.
      </p>
      {sentences.length > 0 && <p className="mt-1.5 text-graphite">{sentences.join(" ")}</p>}
    </div>
  );
}

function FunnelBars({ data }: { data: Analytics }) {
  const { funnel } = data;
  return (
    <section aria-labelledby="funnel" className="mt-12">
      <h2 id="funnel" className="font-serif text-xl font-semibold">
        How far they got
      </h2>
      <p className="mt-1 max-w-prose text-sm text-graphite">
        Each application counts at every stage it reached, even if it was rejected later.
      </p>
      <dl className="mt-5 space-y-3">
        {FUNNEL_STEPS.map(({ key, label, detail }) => {
          const n = funnel[key];
          const share = key === "sent" ? null : percent(n, funnel.sent);
          return (
            <div key={key} className="grid items-center gap-x-4 sm:grid-cols-[12rem_1fr]">
              <dt className="text-sm">
                {label}
                {detail && <span className="block text-xs text-graphite">{detail}</span>}
              </dt>
              <dd className="flex items-center gap-2.5">
                {n > 0 && (
                  <span
                    aria-hidden
                    className="h-4 rounded-r-[4px] bg-ink"
                    // The rest of the row is kept for the count, so the longest bar can't push it out.
                    style={{ width: `calc((100% - 6rem) * ${n / funnel.sent})` }}
                  />
                )}
                <span className="whitespace-nowrap text-sm">
                  <span className="font-semibold">{n}</span>
                  {share && <span className="ml-1.5 text-graphite">{share}</span>}
                </span>
              </dd>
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
    <section aria-labelledby="by-resume" className="mt-14">
      <h2 id="by-resume" className="font-serif text-xl font-semibold">
        By resume sent
      </h2>
      {small && (
        <p className="mt-1 max-w-prose text-sm text-graphite">
          Some rows have fewer than 10 applications, so a difference between them may be chance.
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="mt-3 w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-ink text-graphite">
              <th scope="col" className="py-2 pr-4 font-normal">
                Resume
              </th>
              {FUNNEL_STEPS.map((s) => (
                <th key={s.key} scope="col" className="py-2 pl-4 text-right font-normal">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={`${g.master_id}-${g.kind}`} className="border-b border-rule">
                <th scope="row" className="py-2.5 pr-4 font-medium">
                  {resumeLabel(g)}
                </th>
                {FUNNEL_STEPS.map(({ key }) => {
                  const share = key === "sent" ? null : percent(g.funnel[key], g.funnel.sent);
                  return (
                    <td key={key} className="whitespace-nowrap py-2.5 pl-4 text-right tabular-nums">
                      {g.funnel[key]}
                      {share && <span className="ml-1.5 text-graphite">{share}</span>}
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

const PLOT_PX = 112;

function Weeks({ data }: { data: Analytics }) {
  const { weeks } = data;
  if (weeks.length === 0) return null;
  const max = Math.max(1, ...weeks.map((w) => w.sent));
  const shown = weeks.reduce((sum, w) => sum + w.sent, 0);
  const every = Math.max(1, Math.ceil(weeks.length / 6));
  return (
    <section aria-labelledby="weeks" className="mt-14">
      <h2 id="weeks" className="font-serif text-xl font-semibold">
        Sent each week
      </h2>
      <p className="mt-1 text-sm text-graphite">
        Weeks start on Monday.
        {shown < data.funnel.sent && ` Only the latest ${weeks.length} weeks are shown.`}
      </p>
      <ul aria-label="Key" className="mt-3 flex gap-5 text-sm">
        <li className="flex items-center gap-2">
          <span aria-hidden className="size-2.5 rounded-[2px] bg-ink" /> Got a reply
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden className="size-2.5 rounded-[2px] bg-pencil-grey" /> No reply so far
        </li>
      </ul>
      {/* A box that scrolls also clips, so it reaches up far enough for the notes over the bars. */}
      <div className="-mt-14 max-w-2xl overflow-x-auto pt-[4.5rem]">
        <ol className="flex min-w-[26rem] border-b border-rule">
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
                className="group relative flex min-w-0 flex-1 flex-col items-center justify-end hover:bg-wash"
                style={{ height: PLOT_PX + 24 }}
              >
                {w.sent > 0 && <span className="text-xs">{w.sent}</span>}
                <span className="flex w-full max-w-6 flex-col gap-0.5 px-0.5">
                  {silent > 0 && (
                    <span className="block rounded-t-[4px] bg-pencil-grey" style={bar(silent)} />
                  )}
                  {w.replied > 0 && (
                    <span
                      className={`block bg-ink ${silent === 0 ? "rounded-t-[4px]" : ""}`}
                      style={bar(w.replied)}
                    />
                  )}
                </span>
                <span
                  role="presentation"
                  className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-[3px] border border-rule bg-sheet px-2.5 py-1.5 text-xs group-hover:block group-focus:block ${alignTip}`}
                >
                  <span className="block text-graphite">Week of {label}</span>
                  <span className="block">
                    <strong>{w.sent}</strong> sent
                  </span>
                  <span className="block">
                    <strong>{w.replied}</strong> got a reply
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        <div aria-hidden className="flex min-w-[26rem] text-xs text-graphite">
          {weeks.map((w, i) => (
            <span key={w.starts_on} className="flex min-w-0 flex-1 justify-center whitespace-nowrap pt-1.5">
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
    <section aria-labelledby="behind" className="mt-14">
      <h2 id="behind" className="font-serif text-xl font-semibold">
        The applications behind these numbers
      </h2>
      <div className="overflow-x-auto">
        <table className="mt-3 w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-ink text-graphite">
              <th scope="col" className="py-2 pr-4 font-normal">Company and role</th>
              <th scope="col" className="py-2 pr-4 font-normal">Sent</th>
              <th scope="col" className="py-2 pr-4 font-normal">Result</th>
              <th scope="col" className="py-2 pr-4 font-normal">First reply</th>
              <th scope="col" className="py-2 font-normal">Resume</th>
            </tr>
          </thead>
          <tbody>
            {data.applications.map((a) => (
              <tr key={a.application_id} className="border-b border-rule align-top">
                <td className="py-2.5 pr-4">
                  <Link
                    href={`/applications/${a.application_id}`}
                    className="font-medium text-ink no-underline hover:underline"
                  >
                    {a.company}
                  </Link>
                  <div className="text-graphite">{a.role}</div>
                </td>
                <td className="whitespace-nowrap py-2.5 pr-4">{formatDate(a.applied_at)}</td>
                <td className="py-2.5 pr-4">{resultOf(a, data.reply_window_days)}</td>
                <td className="whitespace-nowrap py-2.5 pr-4">
                  {a.days_to_reply !== null ? (
                    a.days_to_reply === 0 ? "Same day" : `After ${plural(a.days_to_reply, "day")}`
                  ) : (
                    <span className="text-graphite">
                      {a.outcome === "replied" ? "Date unknown" : "None"}
                    </span>
                  )}
                </td>
                <td className="py-2.5">
                  {a.version_id !== null ? (
                    <Link href={`/versions/${a.version_id}`} className="text-blue-pencil">
                      Open it
                    </Link>
                  ) : (
                    <span className="text-graphite">None in Stint</span>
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
