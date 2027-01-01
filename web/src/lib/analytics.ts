import { STATUS_LABEL, type Funnel, type SentApplication } from "@/lib/api/types";

/** Below this many applications a percentage says more than the data does, so show counts. */
const MIN_FOR_PERCENT = 5;

export function percent(n: number, of: number): string | null {
  return of >= MIN_FOR_PERCENT ? `${Math.round((n / of) * 100)}%` : null;
}

export const FUNNEL_STEPS: { key: keyof Funnel; label: string; detail?: string }[] = [
  { key: "sent", label: "Sent" },
  { key: "replied", label: "Got a reply", detail: "including rejections" },
  { key: "advanced", label: "Moved forward", detail: "an assessment or better" },
  { key: "interviewed", label: "Interviewed" },
  { key: "offers", label: "Offer" },
];

const AFTER: Partial<Record<SentApplication["furthest"], string>> = {
  OA: " after the assessment",
  Interview: " after an interview",
  Offer: " after an offer",
};

/** Where an application ended up, with the stage it got to first if it's closed. */
export function resultOf(a: SentApplication, windowDays: number): string {
  if (a.status === "Rejected") return `Rejected${AFTER[a.furthest] ?? ""}`;
  if (a.status === "Ghosted") return `No reply${AFTER[a.furthest] ?? ""}`;
  if (a.status !== "Applied") return STATUS_LABEL[a.status];
  if (a.outcome === "replied") return "Replied";
  return a.outcome === "no_reply" ? `No reply in ${windowDays} days` : "Waiting";
}

export function resumeLabel(g: { kind: SentApplication["resume_kind"]; master_name: string | null }) {
  if (g.kind === "none") return "No resume linked";
  const name = g.master_name ?? "a deleted resume";
  return g.kind === "tailored" ? `Tailored from ${name}` : `${name}, unchanged`;
}

/** What a number on the page counts, for showing just those applications below it. */
export const SHOWN = {
  waiting: { label: "waiting for a reply", has: (a: SentApplication) => a.outcome === "waiting" },
  no_reply: { label: "with no reply", has: (a: SentApplication) => a.outcome === "no_reply" },
  replied: { label: "that got a reply", has: (a: SentApplication) => a.outcome === "replied" },
  advanced: {
    label: "that moved forward",
    has: (a: SentApplication) => ["OA", "Interview", "Offer"].includes(a.furthest),
  },
  interviewed: {
    label: "that got an interview",
    has: (a: SentApplication) => ["Interview", "Offer"].includes(a.furthest),
  },
  offers: { label: "with an offer", has: (a: SentApplication) => a.furthest === "Offer" },
} as const;
export type Shown = keyof typeof SHOWN;

export function toShown(raw: unknown): Shown | null {
  return typeof raw === "string" && raw in SHOWN ? (raw as Shown) : null;
}
