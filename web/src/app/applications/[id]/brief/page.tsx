import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Mark } from "@/components/chip";
import { GitHubMatches } from "@/components/github-matches";
import { JobText } from "@/components/job-text";
import { PageHeader } from "@/components/page-header";
import { getBrief } from "@/lib/api/client";
import type { Brief, Requirement } from "@/lib/api/types";
import { formatDate, formatTime, plural } from "@/lib/format";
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
            className="btn btn-primary"
          >
            Open as PDF
          </a>
        }
      >
        <p className="text-base font-medium text-ink">
          {brief.role} at {brief.company}
        </p>
        <p className="mt-1 text-sm text-ink-muted tabular">
          <Source brief={brief} />
          {brief.applied_at && ` Marked applied on ${formatDate(brief.applied_at)}.`}
        </p>
      </PageHeader>

      {brief.notes.length > 0 && (
        <ul className="mt-5 space-y-1.5 text-sm">
          {brief.notes.map((n) => (
            <li key={n} className="flex items-start gap-2.5">
              <Mark name="attention" className="mt-0.5 size-4" />
              {n}
            </li>
          ))}
        </ul>
      )}

      {hasRequirements && (
        <nav aria-label="On this page" className="mt-5 flex flex-wrap gap-1.5">
          <JumpTo href="#evidence" label="Evidence" count={shown.length} />
          {brief.version_id && <JumpTo href="#left-out" label="Left out" count={cut.length} />}
          <JumpTo href="#gaps" label="Gaps" count={missing.length} />
        </nav>
      )}

      <div className="mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-5">
          {hasRequirements ? (
            <>
              <Group
                id="evidence"
                title={brief.version_id ? "Evidence in this version" : "Evidence in your resume"}
                lede={
                  missing.length + cut.length === 0
                    ? "We found evidence for every term Stint checked. The description may ask for more than these terms."
                    : "Expect questions about each. Know the story behind every line."
                }
                items={shown}
                none="None of the terms Stint checked are in it."
              />
              {brief.version_id && (
                <Group
                  id="left-out"
                  title="Left out of this version"
                  lede="These are in your full resume, so you can bring them up."
                  items={cut}
                  none="Nothing the job asks for was left out."
                />
              )}
              <Group
                id="gaps"
                title="Gaps"
                lede="The job asks for these and your resume doesn't show them. Prepare an honest answer: what you'd need to learn, or the closest thing you've done."
                items={missing}
                none="None among the terms Stint checked."
              />
            </>
          ) : (
            <div className="card p-6">
              <p className="max-w-prose text-ink-muted">
                {brief.jd_markdown
                  ? "No matching terms found. Stint looks for technical terms and the skills in your resume. Read the description below for what it asks."
                  : "Save the job description on the application page first. Stint compares your resume with it."}
              </p>
            </div>
          )}
        </div>

        <aside className="min-w-0 space-y-5">
          {brief.jd_markdown && (
            <section aria-labelledby="repos" className="card p-5">
              <h2 id="repos" className="title-section">
                Projects to mention
              </h2>
              <Suspense fallback={<p className="mt-2 text-sm text-ink-muted">Checking GitHub…</p>}>
                <GitHubMatches applicationId={id} />
              </Suspense>
            </section>
          )}
          {brief.timeline.length > 0 && (
            <details className="card p-5">
              <summary className="title-section cursor-pointer">Email so far ({brief.timeline.length})</summary>
              <ol className="mt-3 divide-y divide-hairline text-sm">
                {brief.timeline.map((t, i) => (
                  <li key={i} className="py-2 first:pt-0 last:pb-0">
                    <span className="text-xs text-ink-muted tabular">{formatDate(t.received_at)}</span>
                    <p className="mt-0.5 text-ink">{t.subject}</p>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </aside>
      </div>

      {brief.jd_markdown && (
        <details className="card mt-5 p-5">
          <summary className="title-section cursor-pointer">The whole job description</summary>
          <p className="mt-2 max-w-prose text-sm text-ink-muted">
            It can ask for things Stint doesn&apos;t look for, such as years of experience.
          </p>
          <div className="mt-4">
            <JobText text={brief.jd_markdown} />
          </div>
        </details>
      )}
    </>
  );
}

/** What the brief was compared with. Which file was sent isn't recorded, so it doesn't say that. */
function Source({ brief: b }: { brief: Brief }) {
  if (b.source === "full_resume" && b.master_id !== null) {
    return (
      <>
        Full resume:{" "}
        <Link href={`/resumes/${b.master_id}`} className="link">
          {b.master_name}
        </Link>
        .
      </>
    );
  }
  if (b.version_id === null || b.version_created_at === null) return null;
  return (
    <>
      {b.source === "built_version" ? "Latest built version" : "Draft without a PDF"}:{" "}
      <Link href={`/versions/${b.version_id}`} className="link">
        made {formatTime(b.version_created_at)}
      </Link>
      .
    </>
  );
}

function JumpTo({ href, label, count }: { href: string; label: string; count: number }) {
  return (
    <a href={href} className="capsule tabular">
      {label} <span className="text-ink-muted">{count}</span>
    </a>
  );
}

const AT_FIRST = 2;

function Group({
  id,
  title,
  lede,
  items,
  none,
}: {
  id: string;
  title: string;
  lede: string;
  items: Requirement[];
  none: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="card scroll-mt-6 p-5 sm:p-6">
      <h2 id={`${id}-heading`} className="title-card">
        {title}
      </h2>
      <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{items.length > 0 ? lede : none}</p>
      {items.length > 0 && (
        <ul className="mt-4 divide-y divide-hairline">
          {items.map((r) => (
            <li key={r.keyword} className="py-3 first:pt-0 last:pb-0">
              <h3 className="text-sm font-semibold text-ink">{r.keyword}</h3>
              <Lines of={r.evidence.slice(0, AT_FIRST)} />
              {r.evidence.length > AT_FIRST && (
                <details className="group/more">
                  <summary className="link mt-1.5 w-fit cursor-pointer text-sm">
                    <span className="group-open/more:hidden">
                      Show {plural(r.evidence.length - AT_FIRST, "more line")}
                    </span>
                    <span className="hidden group-open/more:inline">Show fewer lines</span>
                  </summary>
                  <Lines of={r.evidence.slice(AT_FIRST)} />
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Lines({ of }: { of: Requirement["evidence"] }) {
  return of.map((e) => (
    <p key={`${e.where}-${e.ref}`} className="mt-1 text-base leading-relaxed text-ink-muted">
      {e.text}
      {e.where !== "bullet" && <span className="text-xs"> ({e.where})</span>}
    </p>
  ));
}
