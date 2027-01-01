import Link from "next/link";
import type { ReactNode } from "react";

import { createVersion, markApplied, updateApplication } from "@/app/actions";
import { ActionForm, FollowUpForm, SubmitButton } from "@/components/forms";
import { BuildPdf } from "@/components/version-status";
import type { Application, MasterSummary, Version } from "@/lib/api/types";
import { formatDate, formatTime, relativeDays } from "@/lib/format";
import { nextStep } from "@/lib/next-step";
import { stateText, versionState } from "@/lib/version-state";

/** The steps where the panel itself is where you set the reminder. */
export const REMINDER_STEPS: ReadonlySet<string> = new Set(["set-reminder", "wait", "follow-up"]);

/** The one thing to do now for an application, with the button that does it. */
export function NextStepPanel({
  application: a,
  resumes,
  versions,
  now,
}: {
  application: Application;
  resumes: MasterSummary[];
  /** The newest first. */
  versions: Version[];
  now: Date;
}) {
  const latest = versions[0];
  const older = versions.find((v) => v.pdf_sha256);
  const next = nextStep(a, resumes.length > 0, now);
  const reminder = (
    <FollowUpForm
      applicationId={a.id}
      date={a.next_follow_up_at ? new Date(a.next_follow_up_at).toLocaleDateString("en-CA") : ""}
      action={updateApplication}
      due={next.step === "follow-up"}
      primary={next.step !== "wait"}
    />
  );
  switch (next.step) {
    case "closed":
      return null;
    case "add-resume":
      return (
        <Panel title="Add your resume" text="Stint makes the version for this job from it.">
          <Link href="/resumes/new" className="btn btn-primary">
            Add your resume
          </Link>
        </Panel>
      );
    case "add-description":
      return (
        <Panel
          title="Add the job description"
          text="Stint matches your resume against it, and you'll want it again before an interview."
        >
          <a href="#description" className="btn btn-primary">
            Paste it below
          </a>
        </Panel>
      );
    case "tailor":
      return (
        <Panel
          title="Tailor your resume"
          text="Stint puts what fits this job first. You check every change, then get the PDF."
        >
          <Link href={next.href} className="btn btn-primary">
            Tailor your resume
          </Link>
          <UseUnchanged applicationId={a.id} resumes={resumes} />
        </Panel>
      );
    case "send":
      if (latest && !latest.pdf_sha256) {
        return (
          <Panel
            title="Build the PDF"
            text={stateText("saved", null)}
            more={
              older && (
                <Link href={`/versions/${older.id}`} className="link tabular">
                  Open your PDF from {formatTime(older.created_at, now)}
                </Link>
              )
            }
          >
            <BuildPdf versionId={latest.id} label="Build PDF" />
            <MarkApplied applicationId={a.id} />
          </Panel>
        );
      }
      return (
        <Panel
          title="Send your application"
          text="Stint doesn't send anything. Send the PDF through the company's site, then mark it here."
          more={latest && <CheckLine version={latest} />}
        >
          {latest && (
            <Link href={`/versions/${latest.id}`} className="btn btn-primary">
              Open the PDF
            </Link>
          )}
          <MarkApplied applicationId={a.id} />
        </Panel>
      );
    case "set-reminder":
      return (
        <Panel
          id="follow-up"
          title="Set a reminder to follow up"
          text="If nobody answers, a short message after a week often helps. Stint will list it here on the day."
        >
          {reminder}
        </Panel>
      );
    case "wait":
      return (
        <Panel
          id="follow-up"
          title={`Follow up on ${formatDate(a.next_follow_up_at, now)}`}
          text="Nothing to do until then, unless they answer first."
        >
          {reminder}
        </Panel>
      );
    case "follow-up":
      return (
        <Panel
          id="follow-up"
          title={next.late ? `Follow up: it was due ${relativeDays(a.next_follow_up_at, now)}` : "Follow up today"}
          text="Send them a short message. Then press Done, or choose when to look at this again."
          waiting
        >
          {reminder}
        </Panel>
      );
    case "assess":
      return (
        <Panel
          title="Do the online assessment"
          text="Move this to Interviewing or Rejected when you hear back."
          waiting
        />
      );
    case "prepare":
      return (
        <Panel
          title="Prepare for the interview"
          text="Your brief lists what the job asks for, the lines of your resume that show it, and what's missing."
        >
          <Link href={next.href} className="btn btn-primary">
            Open the interview brief
          </Link>
        </Panel>
      );
    case "answer":
      return (
        <Panel
          title="You have an offer"
          text="Give them your answer. Stint keeps the versions you made and the listing."
        />
      );
  }
}

function Panel({
  title,
  text,
  id,
  waiting = false,
  more,
  children,
}: {
  title: string;
  text: string;
  id?: string;
  /** A line below it, such as how the PDF is doing. */
  more?: ReactNode;
  /** Someone or a date is waiting for this, so the icon is a clock. */
  waiting?: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="Next step"
      id={id}
      className="card mt-6 flex scroll-mt-6 flex-wrap items-center justify-between gap-x-8 gap-y-4 p-5"
    >
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-3.5">
        <span className="tile mt-0.5">
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[2]">
            {waiting ? (
              <>
                <circle cx="12" cy="12" r="9" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5v5l3 1.5" />
              </>
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14m-5-5 5 5-5 5" />
            )}
          </svg>
        </span>
        <div className="max-w-prose">
          <h2 className="title-section">{title}</h2>
          <p className="mt-1 text-sm text-ink-muted">{text}</p>
          {more && <div className="mt-2 text-sm text-ink-muted">{more}</div>}
        </div>
      </div>
      {children && <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>}
    </section>
  );
}

/** How the PDF is doing, next to the button that opens it. */
function CheckLine({ version }: { version: Version }) {
  const state = versionState(version);
  const text = stateText(state, version.ats_problems);
  return state === "passed" ? (
    text
  ) : (
    <Link href={`/versions/${version.id}?tab=ats`} className="link">
      {text}
    </Link>
  );
}

export function MarkApplied({ applicationId }: { applicationId: number }) {
  return (
    <ActionForm action={markApplied} aria-label="Mark as applied">
      <input type="hidden" name="application_id" value={applicationId} />
      <SubmitButton quiet pending="Saving…">
        Mark as applied
      </SubmitButton>
    </ActionForm>
  );
}

/** A version that is the full resume as it stands. With several, the tailoring page has this too. */
function UseUnchanged({
  applicationId,
  resumes,
}: {
  applicationId: number;
  resumes: MasterSummary[];
}) {
  if (resumes.length !== 1) return null;
  return (
    <ActionForm action={createVersion} aria-label="Use my resume unchanged">
      <input type="hidden" name="job_application_id" value={applicationId} />
      <input type="hidden" name="master_id" value={resumes[0].id} />
      <SubmitButton quiet pending="Building the PDF…">
        Use it unchanged
      </SubmitButton>
    </ActionForm>
  );
}
