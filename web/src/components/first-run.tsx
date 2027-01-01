import Link from "next/link";
import type { ReactNode } from "react";

import { loadSample } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { LinkStart } from "@/components/listing-form";
import type { Application, MasterSummary } from "@/lib/api/types";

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

  const steps = <Steps states={states} resume={resume} job={job} />;
  if (job) return <div className="mt-5">{steps}</div>; // above the list

  return (
    <div className="grid items-start gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <div>
        <h1 className="title-hero">Tailor a resume for each job</h1>
        <p className="mt-4 text-base text-ink-muted">
          Your full resume stays on this computer. You review the changes before saving.
        </p>
        <div className="mt-6">{steps}</div>
      </div>
      <ProofSample />
    </div>
  );
}

function Steps({
  states: [first, second, third],
  resume,
  job,
}: {
  states: [State, State, State];
  resume: MasterSummary | undefined;
  job: Application | undefined;
}) {
  return (
    <ol className="card divide-y divide-hairline px-5 py-1">
      <Step n={1} state={first} title="Add your resume">
        {resume ? (
          <Link href={`/resumes/${resume.id}`} className="link">
            {resume.name}
          </Link>
        ) : (
          <>
            <p>Include everything you&apos;ve done. Stint picks what fits each job.</p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Link href="/resumes/new" className="btn btn-primary">
                Import a PDF
              </Link>
              <Link href="/resumes/new?start=blank" className="btn">
                Type it in
              </Link>
            </div>
            <ActionForm action={loadSample} aria-label="Sample data" className="mt-4">
              <SubmitButton quiet pending="Filling Stint…">
                Try sample data
              </SubmitButton>
              <p className="mt-2">Explore a fictional resume and seven jobs. Remove them later.</p>
            </ActionForm>
          </>
        )}
      </Step>
      <Step n={2} state={second} title="Add a job">
        {job ? (
          <Link href={`/applications/${job.id}`} className="link">
            {job.company}, {job.role}
          </Link>
        ) : (
          second === "now" && (
            <>
              <p>
                Paste the link to a listing and Stint fills in the company, the role and the description.
              </p>
              <LinkStart />
            </>
          )
        )}
      </Step>
      <Step n={3} state={third} title="Check the changes and get your PDF">
        {third === "now" && job && (
          <>
            <p>
              {job.archived_jd_markdown
                ? `Stint puts what fits ${job.company} first. Nothing changes until you save it.`
                : `Stint needs the job description from ${job.company} to know what to put first.`}
            </p>
            <Link
              href={`/applications/${job.id}${job.archived_jd_markdown ? "/tailor" : "#description"}`}
              className="btn btn-primary mt-3.5"
            >
              {job.archived_jd_markdown ? "Tailor your resume" : "Add the description"}
            </Link>
          </>
        )}
      </Step>
    </ol>
  );
}

/** Only the step you're on is open. A finished one is a link to what you made, a later one its name. */
function Step({
  n,
  state,
  title,
  children,
}: {
  n: number;
  state: State;
  title: string;
  children: ReactNode;
}) {
  const now = state === "now";
  return (
    <li aria-current={now ? "step" : undefined} className={`flex gap-3.5 ${now ? "items-start py-4" : "items-center py-3"}`}>
      <span
        aria-hidden
        className={`grid size-7 shrink-0 place-items-center rounded-tile text-sm font-semibold tabular ${
          now ? "bg-signal text-on-signal" : state === "done" ? "bg-cloud text-ink" : "bg-cloud text-ink-muted"
        }`}
      >
        {state === "done" ? "✓" : n}
      </span>
      <div className={`min-w-0 flex-1 text-sm text-ink-muted ${now ? "" : "flex flex-wrap items-baseline gap-x-3"}`}>
        <h2 className={now ? "title-section mb-1 text-ink" : "text-sm font-medium"}>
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
    <figure className="xl:mt-1">
      <div className="sky">
        <div className="mb-4 px-1">
          <h2 className="text-sm font-semibold text-ink">Example comparison</h2>
          <p className="text-sm text-ink-muted">See what moved, changed or was left out.</p>
        </div>

        <div className="card @container p-6">
          <p className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-hairline pb-2.5 text-sm">
            <span>
              <strong className="font-semibold">Senior Backend Engineer</strong>{" "}
              <span className="text-ink-muted">· Ledgerline</span>
            </span>
            <span className="text-xs text-ink-muted tabular">Mar 2023 – Present</span>
          </p>
          <ul className="mt-4 space-y-4 text-base">
            <ProofLine note="Moved from 2nd to 1st" at={1}>
              Designed an idempotent webhook ingestion service on Kafka that processes 1.2M events per
              day with zero duplicate charges since launch.
            </ProofLine>
            <ProofLine note="Wording changed" at={2}>
              Rebuilt the invoice reconciliation pipeline in Python and PostgreSQL, cutting{" "}
              <ins className="proof-ins">the</ins> nightly batch <del className="proof-del">time</del> from
              3h 40m to 25m.
            </ProofLine>
            <ProofLine note="Left out here · kept in full resume" at={3}>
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
      className="grid gap-x-5 gap-y-1.5 leading-relaxed @lg:grid-cols-[1fr_9rem]"
      style={{ "--at": at } as React.CSSProperties}
    >
      <p className="relative pl-4">
        <span aria-hidden className="absolute left-0 text-ink-muted">
          •
        </span>
        {children}
      </p>
      <p className="proof-note margin-note pl-4 @lg:pl-0 @lg:pt-0.5">
        {note}
      </p>
    </li>
  );
}
