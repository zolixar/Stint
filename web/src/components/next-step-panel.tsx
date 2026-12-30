import Link from "next/link";
import type { ReactNode } from "react";

import { createVersion, markApplied, updateApplication } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import type { Application, MasterSummary, Version } from "@/lib/api/types";
import { formatDate, relativeDays } from "@/lib/format";
import { nextStep } from "@/lib/next-step";

/** The one thing to do now for an application, with the button that does it. */
export function NextStepPanel({
  application: a,
  resumes,
  latest,
  now,
}: {
  application: Application;
  resumes: MasterSummary[];
  latest: Version | undefined;
  now: Date;
}) {
  const next = nextStep(a, resumes.length > 0, now);
  switch (next.step) {
    case "closed":
      return null;
    case "add-resume":
      return (
        <Panel title="Add your resume" text="Stint makes the version for this job from it." tone="accent">
          <Link href="/resumes/new" className="btn no-underline">
            Add your resume
          </Link>
        </Panel>
      );
    case "add-description":
      return (
        <Panel
          title="Add the job description"
          text="Stint matches your resume against it, and you'll want it again before an interview."
          tone="accent"
        >
          <a href="#description" className="btn no-underline">
            Paste it below
          </a>
        </Panel>
      );
    case "tailor":
      return (
        <Panel
          title="Tailor your resume"
          text="Stint puts what fits this job first. You check every change, then get the PDF."
          tone="accent"
        >
          <Link href={next.href} className="btn no-underline">
            Tailor your resume
          </Link>
          <UseUnchanged applicationId={a.id} resumes={resumes} />
        </Panel>
      );
    case "send":
      return (
        <Panel
          title="Send your application"
          text="Your resume for this job is ready. Send the PDF through the company's site, then mark it here."
          tone="accent"
        >
          {latest && (
            <Link href={`/versions/${latest.id}`} className="btn no-underline">
              {latest.pdf_sha256 ? "Open the PDF" : "Finish the PDF"}
            </Link>
          )}
          <MarkApplied applicationId={a.id} />
        </Panel>
      );
    case "set-reminder":
      return (
        <Panel
          title="Set a reminder to follow up"
          text="If nobody answers, a short message after a week often helps. Stint will list it here on the day."
        >
          <Remind applicationId={a.id} days={[7, 14]} />
        </Panel>
      );
    case "wait":
      return (
        <Panel
          title={`Follow up on ${formatDate(a.next_follow_up_at, now)}`}
          text="Nothing to do until then, unless they answer first."
          tone="calm"
        />
      );
    case "follow-up":
      return (
        <Panel
          title={next.late ? `Follow up: it was due ${relativeDays(a.next_follow_up_at, now)}` : "Follow up today"}
          text="Send them a short message, then choose when to look at this again."
          tone={next.late ? "danger" : "warn"}
        >
          <Remind applicationId={a.id} days={[7]} done />
        </Panel>
      );
    case "assess":
      return (
        <Panel
          title="Do the online assessment"
          text="Move this to Interviewing or Rejected when you hear back."
          tone="warn"
        />
      );
    case "prepare":
      return (
        <Panel
          title="Prepare for the interview"
          text="Your brief lists what the job asks for, the lines of your resume that show it, and what's missing."
          tone="accent"
        >
          <Link href={next.href} className="btn no-underline">
            Open the interview brief
          </Link>
        </Panel>
      );
    case "answer":
      return (
        <Panel
          title="You have an offer"
          text="Give them your answer. Stint keeps everything you sent."
          tone="accent"
        />
      );
  }
}

type Tone = "default" | "accent" | "warn" | "danger" | "calm";

const TONE_CLASS: Record<Tone, string> = {
  default: "",
  accent: "card-glass-accent",
  warn: "card-glass-warn",
  danger: "card-glass-danger",
  calm: "",
};

const TONE_TILE: Record<Tone, string> = {
  default: "var(--cat-blue)",
  accent: "var(--green)",
  warn: "var(--amber)",
  danger: "var(--red)",
  calm: "var(--ink-faint)",
};

function Panel({
  title,
  text,
  tone = "default",
  children,
}: {
  title: string;
  text: string;
  tone?: Tone;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="Next step"
      className={`card-glass mt-7 flex flex-wrap items-center justify-between gap-x-8 gap-y-4 p-5 ${TONE_CLASS[tone]}`}
    >
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-3.5">
        <span className="icon-tile mt-0.5" style={{ "--tile-c": TONE_TILE[tone] } as React.CSSProperties}>
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[2]">
            {tone === "danger" || tone === "warn" ? (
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
          <h2 className={`title-section ${tone === "danger" ? "text-red-pencil" : ""}`}>{title}</h2>
          <p className="mt-1 text-sm text-ink-muted">{text}</p>
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </section>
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

const LATER: Record<number, string> = { 7: "In a week", 14: "In two weeks" };

function Remind({ applicationId, days, done }: { applicationId: number; days: number[]; done?: boolean }) {
  return (
    <ActionForm action={updateApplication} aria-label="Follow-up reminder" className="flex flex-wrap gap-2">
      <input type="hidden" name="application_id" value={applicationId} />
      {days.map((n) => (
        <SubmitButton key={n} quiet={n !== days[0]} pending="Saving…" name="remind_in" value={String(n)}>
          {done ? `Done, again ${LATER[n].toLowerCase()}` : LATER[n]}
        </SubmitButton>
      ))}
      {done && (
        <SubmitButton quiet pending="Saving…" name="remind_in" value="0">
          Done
        </SubmitButton>
      )}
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
