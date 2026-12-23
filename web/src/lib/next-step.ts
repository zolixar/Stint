import { CLOSED_STATUSES, type Application } from "@/lib/api/types";
import { dayDelta, formatDate, plural } from "@/lib/format";

/** What an application needs from you next, in the order things happen. */
export type Step =
  | "add-resume"
  | "add-description"
  | "tailor"
  | "send"
  | "set-reminder"
  | "wait"
  | "follow-up"
  | "assess"
  | "prepare"
  | "answer"
  | "closed";

export type NextStep = { step: Step; label: string; href: string; late: boolean };

type Facts = Pick<
  Application,
  "id" | "status" | "archived_jd_markdown" | "version_count" | "next_follow_up_at"
>;

export function nextStep(a: Facts, hasResume: boolean, now = new Date()): NextStep {
  const page = `/applications/${a.id}`;
  const go = (step: Step, label: string, href = page, late = false) => ({ step, label, href, late });

  if (CLOSED_STATUSES.has(a.status)) return go("closed", "Nothing left to do");
  if (a.status === "Saved") {
    if (!hasResume) return go("add-resume", "Add your resume", "/resumes/new");
    if (!a.archived_jd_markdown) return go("add-description", "Add the description");
    if (a.version_count === 0) return go("tailor", "Tailor your resume", `${page}/tailor`);
    return go("send", "Send your application");
  }

  const due = a.next_follow_up_at ? dayDelta(a.next_follow_up_at, now) : null;
  if (due !== null && due < 0) return go("follow-up", `Follow up, ${plural(-due, "day")} late`, page, true);
  if (due === 0) return go("follow-up", "Follow up today");
  if (a.status === "Interview") return go("prepare", "Prepare for the interview", `${page}/brief`);
  if (a.status === "OA") return go("assess", "Do the assessment");
  if (a.status === "Offer") return go("answer", "Answer the offer");
  return due === null
    ? go("set-reminder", "Set a reminder")
    : go("wait", `Follow up on ${formatDate(a.next_follow_up_at, now)}`);
}
