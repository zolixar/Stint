import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { GitHubMatches } from "@/components/github-matches";
import { JobText } from "@/components/job-text";
import { PageHeader } from "@/components/page-header";
import { getBrief } from "@/lib/api/client";
import type { Requirement } from "@/lib/api/types";
import { formatDate, plural } from "@/lib/format";
import { orNotFound, routeId, titleFrom } from "@/lib/page";

export function generateMetadata({
  params,
}: PageProps<"/applications/[id]/brief">): Promise<Metadata> {
  return titleFrom(params, getBrief, (b) => `Interview at ${b.company}`, "Interview brief");
}

export default function BriefPage({ params }: PageProps<"/applications/[id]/brief">) {
  return (
    <div className="max-w-5xl">
      <Suspense fallback={<p className="text-sm text-ink-muted">Preparing the brief…</p>}>
        <BriefView params={params} />
      </Suspense>
    </div>
  );
}

async function BriefView({ params }: { params: Promise<{ id: string }> }) {
  const id = await routeId(params);
  const brief = await orNotFound(getBrief(id));
  const by = (c: Requirement["coverage"]) => brief.requirements.filter((r) => r.coverage === c);
  const missing = by("missing");
  const cut = by("cut");
  const shown = by("shown");
  const hasRequirements = brief.requirements.length > 0;

  return (
    <>
      <PageHeader
        back={{ href: `/applications/${id}`, label: brief.company }}
        title="Interview brief"
        actions={
          <a
            href={`/backend/applications/${id}/brief.pdf`}
            target="_blank"
            rel="noreferrer"
            className="btn no-underline"
          >
            Open as PDF
          </a>
        }
      >
        <p className="font-display text-base font-medium text-ink">
          {brief.role} at {brief.company}
        </p>
        <p className="mt-1 text-sm text-ink-muted">
          {brief.applied_at && `Applied ${formatDate(brief.applied_at)}. `}
          {brief.version_id && (
            <>
              Compared with{" "}
              <Link href={`/versions/${brief.version_id}`} className="font-medium text-blue-pencil hover:underline">
                the resume you made for this job
              </Link>
              .
            </>
          )}
        </p>
      </PageHeader>

      {brief.notes.length > 0 && (
        <ul className="card-glass card-glass-warn mt-6 space-y-1.5 p-4 text-sm text-amber">
          {brief.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      <div className="mt-8 grid items-start gap-6 lg:grid-cols-[1fr_19rem]">
        <div className="space-y-5">
          {hasRequirements ? (
            <>
              <Group
                title="Gaps"
                lede={
                  missing.length
                    ? "The job asks for these and your resume doesn't show them. Prepare an honest answer: what you'd need to learn, or the closest thing you've done."
                    : "Your resume shows everything the job asks for."
                }
                tone="red"
                items={missing}
              />
              {cut.length > 0 && (
                <Group
                  title="Left out of this version"
                  lede="These are in your full resume, so you can bring them up."
                  tone="blue"
                  items={cut}
                />
              )}
              {shown.length > 0 && (
                <Group
                  title={brief.version_id ? "On the resume you sent" : "In your resume"}
                  lede="Expect questions about each. Know the story behind every line."
                  tone="green"
                  items={shown}
                />
              )}
            </>
          ) : (
            <div className="card-glass p-6">
              <p className="max-w-prose text-ink-muted">
                {brief.jd_markdown
                  ? "Stint looks for technical terms and the skills in your resume, and found none in this description."
                  : "Save the job description on the application page first. Stint compares your resume with it."}
              </p>
            </div>
          )}
        </div>

        <aside className="space-y-5">
          {brief.jd_markdown && (
            <section aria-labelledby="repos" className="card-glass p-5">
              <h2 id="repos" className="heading-card">
                Projects to mention
              </h2>
              <Suspense fallback={<p className="mt-2 text-sm text-ink-muted">Checking GitHub…</p>}>
                <GitHubMatches applicationId={id} />
              </Suspense>
            </section>
          )}
          <section aria-labelledby="timeline" className="card-glass p-5">
            <h2 id="timeline" className="heading-card">
              Email so far
            </h2>
            {brief.timeline.length ? (
              <ol className="mt-3 divide-y divide-hair-soft text-sm">
                {brief.timeline.map((t, i) => (
                  <li key={i} className="py-2 first:pt-0 last:pb-0">
                    <span className="font-mono text-xs text-ink-faint tabular">{formatDate(t.received_at)}</span>
                    <p className="mt-0.5 text-ink">{t.subject}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-sm text-ink-muted">None in Stint.</p>
            )}
          </section>
        </aside>
      </div>

      {brief.jd_markdown && (
        <details className="card-glass mt-6 p-6">
          <summary className="cursor-pointer font-display text-base font-semibold text-ink">
            Job description
          </summary>
          <div className="mt-4">
            <JobText text={brief.jd_markdown} />
          </div>
        </details>
      )}
    </>
  );
}

const GROUP_STYLE = {
  red: { card: "card-glass-danger", pill: "pill-red", dot: "var(--red)" },
  blue: { card: "", pill: "pill-blue", dot: "var(--cat-blue)" },
  green: { card: "card-glass-accent", pill: "pill-green", dot: "var(--green)" },
} as const;

function Group({
  title,
  lede,
  tone,
  items,
}: {
  title: string;
  lede: string;
  tone: keyof typeof GROUP_STYLE;
  items: Requirement[];
}) {
  const s = GROUP_STYLE[tone];
  return (
    <section aria-label={title} className={`card-glass p-6 ${items.length > 0 ? s.card : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="heading-section flex items-center gap-2.5">
          <span aria-hidden className="size-2.5 rounded-full" style={{ background: s.dot }} />
          {title}
        </h2>
        {items.length > 0 && <span className={`pill ${s.pill} tabular`}>{items.length}</span>}
      </div>
      <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{lede}</p>
      {items.length > 0 && (
        <ul className="mt-4 divide-y divide-hair-soft">
          {items.map((r) => (
            <li key={r.keyword} className="py-3 first:pt-0 last:pb-0">
              <span className="font-display text-sm font-bold text-ink">{r.keyword}</span>
              {r.evidence.slice(0, 2).map((e) => (
                <p key={`${e.where}-${e.ref}`} className="mt-1 text-[0.92rem] leading-relaxed text-ink-muted">
                  {e.text}
                </p>
              ))}
              {r.evidence.length > 2 && (
                <p className="mt-1 text-xs text-ink-faint">and {plural(r.evidence.length - 2, "more line")}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
