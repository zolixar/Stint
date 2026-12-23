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
      <Suspense fallback={<p className="text-graphite">Preparing the brief…</p>}>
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
        <p className="text-lg">
          {brief.role} at {brief.company}
        </p>
        <p className="mt-1 text-sm">
          {brief.applied_at && `Applied ${formatDate(brief.applied_at)}. `}
          {brief.version_id && (
            <>
              Compared with{" "}
              <Link href={`/versions/${brief.version_id}`} className="text-blue-pencil">
                the resume you made for this job
              </Link>
              .
            </>
          )}
        </p>
      </PageHeader>

      {brief.notes.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm text-amber">
          {brief.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      <div className="mt-10 grid gap-12 lg:grid-cols-[1fr_18rem]">
        <div className="space-y-10">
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
                  tone="ink"
                  items={shown}
                />
              )}
            </>
          ) : (
            <p className="max-w-prose text-graphite">
              {brief.jd_markdown
                ? "Stint looks for technical terms and the skills in your resume, and found none in this description."
                : "Save the job description on the application page first. Stint compares your resume with it."}
            </p>
          )}
        </div>

        <aside className="space-y-10">
          {brief.jd_markdown && (
            <section aria-labelledby="repos">
              <h2 id="repos" className="font-serif text-xl font-semibold">
                Projects to mention
              </h2>
              <Suspense fallback={<p className="mt-2 text-sm text-graphite">Checking GitHub…</p>}>
                <GitHubMatches applicationId={id} />
              </Suspense>
            </section>
          )}
          <section aria-labelledby="timeline">
            <h2 id="timeline" className="font-serif text-xl font-semibold">
              Email so far
            </h2>
            {brief.timeline.length ? (
              <ol className="mt-3 space-y-2 text-sm">
                {brief.timeline.map((t, i) => (
                  <li key={i}>
                    <span className="text-graphite">{formatDate(t.received_at)}:</span> {t.subject}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-sm text-graphite">None in Stint.</p>
            )}
          </section>
        </aside>
      </div>

      {brief.jd_markdown && (
        <details className="mt-12 border-t border-rule pt-6">
          <summary className="cursor-pointer font-serif text-xl font-semibold">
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

const TONE = { red: "border-red-pencil", blue: "border-blue-pencil", ink: "border-ink" } as const;

function Group({
  title,
  lede,
  tone,
  items,
}: {
  title: string;
  lede: string;
  tone: keyof typeof TONE;
  items: Requirement[];
}) {
  return (
    <section aria-label={title} className={`border-l-2 pl-5 ${TONE[tone]}`}>
      <h2 className="font-serif text-xl font-semibold">
        {title} <span className="font-sans text-base font-normal text-graphite">{items.length || ""}</span>
      </h2>
      <p className="mt-1 max-w-prose text-sm text-graphite">{lede}</p>
      {items.length > 0 && (
        <ul className="mt-4 space-y-3">
          {items.map((r) => (
            <li key={r.keyword}>
              <span className="font-semibold">{r.keyword}</span>
              {r.evidence.slice(0, 2).map((e) => (
                <p key={`${e.where}-${e.ref}`} className="mt-0.5 font-serif text-[0.95rem] leading-relaxed">
                  {e.text}
                </p>
              ))}
              {r.evidence.length > 2 && (
                <p className="text-xs text-graphite">and {plural(r.evidence.length - 2, "more line")}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
