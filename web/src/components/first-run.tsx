import Link from "next/link";
import type { ReactNode } from "react";

import { loadSample } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { LinkStart } from "@/components/listing-form";
import type { Application, MasterSummary } from "@/lib/api/types";
import { plural } from "@/lib/format";

type State = "done" | "now" | "later";

/**
 * What a new user sees instead of an empty list: the three things Stint needs, with the current
 * one ready to do, beside an example of the marks. Stays until the first version is made.
 */
export function FirstRun({
  resume,
  job,
}: {
  resume: MasterSummary | undefined;
  job: Application | undefined;
}) {
  const states: [State, State, State] = [
    resume ? "done" : "now",
    job ? "done" : resume ? "now" : "later",
    resume && job ? "now" : "later",
  ];

  // Once there's a job, show the steps in one compact strip above the pipeline.
  if (job) {
    return (
      <div className="mt-7">
        <Steps states={states} resume={resume} job={job} compact />
      </div>
    );
  }

  return (
    <div className="grid items-start gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <div>
        <p className="group-label mb-3">Local-first workspace</p>
        <h1 className="title-hero">
          Make a resume for each job you apply to
        </h1>
        <p className="mt-4 text-base text-ink-muted">
          Keep one full resume here. Stint makes a version of it for every job, using only what you
          wrote, and marks each change so you can check it.
        </p>
        <div className="mt-8">
          <Steps states={states} resume={resume} job={job} />
        </div>
        {!resume && (
          <div className="card mt-8 p-5">
            <ActionForm action={loadSample} aria-label="Sample data">
              <p className="mb-3 text-sm text-ink-muted">
                Rather look around first? Fill Stint with a made-up person&apos;s resume and
                applications. You can remove them at any time.
              </p>
              <SubmitButton quiet pending="Filling Stint…">
                Try it with sample data
              </SubmitButton>
            </ActionForm>
          </div>
        )}
      </div>
      <ProofSample />
    </div>
  );
}

function Steps({
  states: [first, second, third],
  resume,
  job,
  compact = false,
}: {
  states: [State, State, State];
  resume: MasterSummary | undefined;
  job: Application | undefined;
  compact?: boolean;
}) {
  return (
    <ol className={compact ? "cells grid-cols-1 md:grid-cols-3" : "space-y-4"}>
      <Step n={1} state={first} title="Add your resume" compact={compact}>
        {resume ? (
          <p className="mt-1 text-sm text-ink-muted">
            <Link href={`/resumes/${resume.id}`} className="link">
              {resume.name}
            </Link>
            , <span className="tabular">{plural(resume.bullet_count, "bullet")}</span>
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm text-ink-muted">
              Import the PDF you have, or type it in. Include everything you&apos;ve done: Stint
              picks what fits each job.
            </p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Link href="/resumes/new" className="btn btn-primary">
                Import a PDF
              </Link>
              <Link href="/resumes/new?start=blank" className="btn">
                Type it in
              </Link>
            </div>
          </>
        )}
      </Step>
      <Step n={2} state={second} title="Add a job" compact={compact}>
        {job ? (
          <p className="mt-1 text-sm text-ink-muted">
            <Link href={`/applications/${job.id}`} className="link">
              {job.company}
            </Link>
            , {job.role}
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm text-ink-muted">
              Paste the link to a listing and Stint fills in the company, the role and the
              description.
            </p>
            {second === "now" && <LinkStart />}
          </>
        )}
      </Step>
      <Step n={3} state={third} title="Check the changes and get your PDF" compact={compact}>
        {third === "now" && job ? (
          <>
            <p className="mt-1 text-sm text-ink-muted">
              {job.archived_jd_markdown
                ? "Stint puts what fits this job first. Nothing changes until you save it."
                : "Stint needs the job description to know what to put first."}
            </p>
            <Link
              href={`/applications/${job.id}${job.archived_jd_markdown ? "/tailor" : "#description"}`}
              className="btn btn-primary mt-3.5"
            >
              {job.archived_jd_markdown ? "Tailor your resume" : "Add the description"}
            </Link>
          </>
        ) : (
          <p className="mt-1 text-sm text-ink-muted">
            Stint puts what fits the job first. You see every change before you save it.
          </p>
        )}
      </Step>
    </ol>
  );
}

function Step({
  n,
  state,
  title,
  compact,
  children,
}: {
  n: number;
  state: State;
  title: string;
  compact: boolean;
  children: ReactNode;
}) {
  const badge =
    state === "done"
      ? "bg-fill text-ink"
      : state === "now"
        ? "bg-signal text-on-signal"
        : "bg-fill text-ink-muted";

  return (
    <li
      aria-current={state === "now" ? "step" : undefined}
      className={
        compact
          ? "flex items-start gap-3.5 p-5"
          : "card flex items-start gap-3.5 p-4"
      }
    >
      <span
        aria-hidden
        className={`grid size-8 shrink-0 place-items-center rounded-tile text-sm font-semibold tabular ${badge}`}
      >
        {state === "done" ? "✓" : n}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className={`title-section ${state === "later" ? "text-ink-muted" : ""}`}>
          {title}
          {state === "done" && <span className="sr-only"> (done)</span>}
        </h2>
        {children}
      </div>
    </li>
  );
}

/** What the marks look like. They draw themselves once, one line after the other. */
function ProofSample() {
  return (
    <figure className="lg:mt-1">
      <div className="card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2.5">
            <span className="tile">
              <svg aria-hidden viewBox="0 0 20 20" className="size-4 fill-none stroke-current stroke-[2]">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 10.5 8 14l7.5-8" />
              </svg>
            </span>
            <div>
              <p className="text-sm font-semibold text-ink">Proof preview</p>
              <p className="text-xs text-ink-muted">Every edit verified against your full resume</p>
            </div>
          </div>
          <span className="chip">0 invented facts</span>
        </div>

        <div className="rounded-inset border border-edge p-6">
          <p className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-hairline pb-2.5 text-sm">
            <span>
              <strong className="font-semibold">Senior Backend Engineer</strong>{" "}
              <span className="text-ink-muted">· Ledgerline</span>
            </span>
            <span className="text-xs text-ink-muted tabular">Mar 2023 – Present</span>
          </p>
          <ul className="mt-4 space-y-4 text-base">
            <ProofLine note="moved up · Kafka" at={1}>
              Designed an idempotent webhook ingestion service on Kafka that processes 1.2M events per
              day with zero duplicate charges since launch.
            </ProofLine>
            <ProofLine note="two words edited" at={2}>
              Rebuilt the invoice reconciliation pipeline in Python and PostgreSQL, cutting{" "}
              <ins className="proof-ins">the</ins> nightly batch <del className="proof-del">time</del> from
              3h 40m to 25m.
            </ProofLine>
            <ProofLine note="left out this time" at={3}>
              <del className="proof-del">
                Mentored three engineers through their first production launches and ran the weekly
                backend design review.
              </del>
            </ProofLine>
          </ul>
        </div>
      </div>
      <figcaption className="mt-3 px-1 text-xs text-ink-muted">
        An example of what you check in step 3, for a job at a payments company.
      </figcaption>
    </figure>
  );
}

function ProofLine({ note, at, children }: { note: string; at: number; children: ReactNode }) {
  return (
    <li
      className="grid gap-x-5 gap-y-1.5 leading-relaxed sm:grid-cols-[1fr_9rem]"
      style={{ "--at": at } as React.CSSProperties}
    >
      <p className="relative pl-4">
        <span aria-hidden className="absolute left-0 text-ink-muted">
          •
        </span>
        {children}
      </p>
      <p className="proof-note margin-note pl-4 sm:pl-0 sm:pt-0.5">
        {note}
      </p>
    </li>
  );
}
