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
 * one ready to do, beside what comes out of it. It stays until the first version is made.
 */
export function FirstRun({
  resume,
  job,
}: {
  resume: MasterSummary | undefined;
  job: Application | undefined;
}) {
  const steps = (
    <Steps
      states={[
        resume ? "done" : "now",
        job ? "done" : resume ? "now" : "later",
        resume && job ? "now" : "later",
      ]}
      resume={resume}
      job={job}
    />
  );
  // Once there's a job, the list of applications needs the room.
  if (job) return <div className="mt-6 border-y border-rule py-6">{steps}</div>;

  return (
    <div className="grid items-start gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,25rem)_minmax(0,1fr)]">
      <div>
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-balance">
          Make a resume for each job you apply to
        </h1>
        <p className="mt-3 text-graphite">
          Keep one full resume here. Stint makes a version of it for every job, using only what you
          wrote, and marks each change so you can check it.
        </p>
        <div className="mt-9">{steps}</div>
        {!resume && (
          <ActionForm action={loadSample} aria-label="Sample data" className="mt-10 border-t border-rule pt-5">
            <p className="mb-3 text-sm text-graphite">
              Rather look around first? Fill Stint with a made-up person&apos;s resume and
              applications. You can remove them at any time.
            </p>
            <SubmitButton quiet pending="Filling Stint…">
              Try it with sample data
            </SubmitButton>
          </ActionForm>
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
}: {
  states: [State, State, State];
  resume: MasterSummary | undefined;
  job: Application | undefined;
}) {
  return (
    <ol className={job ? "grid gap-x-10 gap-y-6 md:grid-cols-3" : "space-y-7"}>
      <Step n={1} state={first} title="Add your resume">
        {resume ? (
          <p className="text-sm text-graphite">
            <Link href={`/resumes/${resume.id}`} className="text-blue-pencil">
              {resume.name}
            </Link>
            , {plural(resume.bullet_count, "bullet")}
          </p>
        ) : (
          <>
            <p className="text-graphite">
              Import the PDF you have, or type it in. Include everything you&apos;ve done: Stint
              picks what fits each job.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link href="/resumes/new" className="btn no-underline">
                Import a PDF
              </Link>
              <Link href="/resumes/new?start=blank" className="btn-quiet no-underline">
                Type it in
              </Link>
            </div>
          </>
        )}
      </Step>
      <Step n={2} state={second} title="Add a job">
        {job ? (
          <p className="text-sm text-graphite">
            <Link href={`/applications/${job.id}`} className="text-blue-pencil">
              {job.company}
            </Link>
            , {job.role}
          </p>
        ) : (
          <>
            <p className="text-graphite">
              Paste the link to a listing and Stint fills in the company, the role and the
              description.
            </p>
            {second === "now" && <LinkStart />}
          </>
        )}
      </Step>
      <Step n={3} state={third} title="Check the changes and get your PDF">
        {third === "now" && job ? (
          // Whatever stage the job is at: this step is about making the first version.
          <>
            <p className="text-graphite">
              {job.archived_jd_markdown
                ? "Stint puts what fits this job first. Nothing changes until you save it."
                : "Stint needs the job description to know what to put first."}
            </p>
            <Link
              href={`/applications/${job.id}${job.archived_jd_markdown ? "/tailor" : "#description"}`}
              className="btn mt-3 no-underline"
            >
              {job.archived_jd_markdown ? "Tailor your resume" : "Add the description"}
            </Link>
          </>
        ) : (
          <p className="text-graphite">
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
  children,
}: {
  n: number;
  state: State;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[2rem_1fr]" aria-current={state === "now" ? "step" : undefined}>
      <span
        aria-hidden
        className={`font-serif text-2xl leading-7 ${
          state === "done" ? "text-blue-pencil" : state === "now" ? "text-ink" : "text-graphite"
        }`}
      >
        {state === "done" ? "✓" : n}
      </span>
      <div>
        <h2 className={`font-semibold leading-7 ${state === "later" ? "text-graphite" : ""}`}>
          {title}
          {state === "done" && <span className="sr-only"> (done)</span>}
        </h2>
        {children}
      </div>
    </li>
  );
}

/** A corner of a marked-up resume: the clearest way to say what Stint does. */
function ProofSample() {
  return (
    <figure className="lg:mt-2">
      <div className="bg-sheet px-6 py-7 font-serif shadow-[0_0_0_1px_var(--color-rule)] sm:px-8">
        <p className="flex flex-wrap justify-between gap-x-4 border-b border-ink pb-1">
          <span>
            <strong className="font-semibold">Senior Backend Engineer</strong>, Ledgerline
          </span>
          <span className="text-graphite">Mar 2023 – Present</span>
        </p>
        <ul className="mt-4 space-y-4">
          <ProofLine note="moved up: the job asks for Kafka" at={1}>
            Designed an idempotent webhook ingestion service on Kafka that processes 1.2M events per
            day with zero duplicate charges since launch.
          </ProofLine>
          <ProofLine note="two words changed" at={2}>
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
      <figcaption className="mt-3 text-sm text-graphite">
        An example of what you check in step 3, for a job at a payments company.
      </figcaption>
    </figure>
  );
}

function ProofLine({ note, at, children }: { note: string; at: number; children: ReactNode }) {
  return (
    <li
      className="grid gap-x-6 leading-relaxed sm:grid-cols-[1fr_8.5rem]"
      style={{ "--at": at } as React.CSSProperties}
    >
      <p className="relative pl-4">
        <span aria-hidden className="absolute left-0">
          •
        </span>
        {children}
      </p>
      <p className="proof-note margin-note pl-4 sm:pl-0 sm:pt-0.5">{note}</p>
    </li>
  );
}
