import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { GitHubMatches } from "@/components/github-matches";
import { ApiError, api, unwrap } from "@/lib/api/client";
import type { Brief, Requirement } from "@/lib/api/types";
import { formatDate, parsePositiveInt, plural, shortSha } from "@/lib/format";

export async function generateMetadata({
  params,
}: PageProps<"/applications/[id]/brief">): Promise<Metadata> {
  const id = parsePositiveInt((await params).id);
  if (id === null) return { title: "Interview brief" };
  try {
    const brief = await unwrap(
      api.GET("/api/applications/{application_id}/brief", { params: { path: { application_id: id } } }),
    );
    return { title: `Brief: ${brief.company}` };
  } catch {
    return { title: "Interview brief" };
  }
}

export default function BriefPage({ params }: PageProps<"/applications/[id]/brief">) {
  return (
    <div className="mx-auto max-w-5xl">
      <Suspense fallback={<p className="text-graphite">Preparing the brief…</p>}>
        <BriefView params={params} />
      </Suspense>
    </div>
  );
}

async function BriefView({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const id = parsePositiveInt((await params).id);
  if (id === null) notFound();
  let brief: Brief;
  try {
    brief = await unwrap(
      api.GET("/api/applications/{application_id}/brief", { params: { path: { application_id: id } } }),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const by = (c: Requirement["coverage"]) => brief.requirements.filter((r) => r.coverage === c);
  const missing = by("missing");
  const cut = by("cut");
  const shown = by("shown");
  const hasRequirements = brief.requirements.length > 0;

  return (
    <>
      <p className="text-sm">
        <Link href={`/applications/${id}`} className="text-graphite">
          {brief.company}
        </Link>
      </p>
      <header className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl font-semibold tracking-tight">Interview brief</h1>
          <p className="mt-1 text-lg text-graphite">
            {brief.role} at {brief.company}
          </p>
          <p className="mt-1 text-sm text-graphite">
            {brief.applied_at && `Applied ${formatDate(brief.applied_at)}. `}
            {brief.version_id ? (
              <>
                You sent{" "}
                <Link href={`/versions/${brief.version_id}`} className="text-blue-pencil">
                  version {brief.version_id}
                </Link>
                {brief.version_pdf_sha256 && `, PDF ${shortSha(brief.version_pdf_sha256)}`}.
              </>
            ) : null}
          </p>
        </div>
        <a href={`/backend/applications/${id}/brief.pdf`} target="_blank" rel="noreferrer" className="btn no-underline">
          Open as PDF
        </a>
      </header>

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
                    ? "The job asks for these and nothing you've verified shows them. Prepare an honest answer: what you'd need to learn, or the closest thing you have done."
                    : "Nothing the job asks for is missing from your verified experience."
                }
                tone="red"
                items={missing}
              />
              {cut.length > 0 && (
                <Group
                  title="Real experience you cut from this version"
                  lede="Your master resume backs these, so you can bring them up in conversation."
                  tone="blue"
                  items={cut}
                />
              )}
              {shown.length > 0 && (
                <Group
                  title="On the resume you sent"
                  lede="Expect follow-up questions on each. Know the story behind every line."
                  tone="ink"
                  items={shown}
                />
              )}
            </>
          ) : (
            <p className="max-w-prose text-graphite">
              {brief.jd_markdown
                ? "No known technical requirements were extracted from this job description yet."
                : "Save the job description on the application page to map requirements against your verified resume."}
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
              <p className="mt-2 text-sm text-graphite">No synced email for this application.</p>
            )}
          </section>
        </aside>
      </div>

      {brief.jd_markdown && (
        <details className="mt-12 border-t border-rule pt-6">
          <summary className="cursor-pointer font-serif text-xl font-semibold">
            Job description, as archived
          </summary>
          <div className="mt-4 max-w-prose text-[0.95rem] leading-relaxed whitespace-pre-wrap">
            {brief.jd_markdown}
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
                  {e.text}{" "}
                  <span className="font-mono text-xs text-graphite">{e.ref}</span>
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
