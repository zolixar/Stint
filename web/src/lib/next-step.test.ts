import { describe, expect, it } from "vitest";

import type { ApplicationStatus } from "@/lib/api/types";
import { STATUSES } from "@/lib/api/types";

import { nextStep } from "./next-step";

const now = new Date("2026-12-23T12:00:00");
const inDays = (n: number) => new Date(2026, 11, 23 + n, 9).toISOString();

const application = (
  status: ApplicationStatus,
  facts: { jd?: string; versions?: number; followUp?: number } = {},
) => ({
  id: 7,
  status,
  archived_jd_markdown: facts.jd ?? null,
  version_count: facts.versions ?? 0,
  next_follow_up_at: facts.followUp === undefined ? null : inDays(facts.followUp),
});

describe("nextStep", () => {
  it("walks a saved job from an empty app to sending it", () => {
    const steps = [
      nextStep(application("Saved"), false, now),
      nextStep(application("Saved"), true, now),
      nextStep(application("Saved", { jd: "Python" }), true, now),
      nextStep(application("Saved", { jd: "Python", versions: 1 }), true, now),
    ];
    expect(steps.map((s) => [s.step, s.href])).toEqual([
      ["add-resume", "/resumes/new"],
      ["add-description", "/applications/7"],
      ["tailor", "/applications/7/tailor"],
      ["send", "/applications/7"],
    ]);
  });

  it("asks for a reminder once applied, then waits for that day", () => {
    expect(nextStep(application("Applied"), true, now).step).toBe("set-reminder");
    const waiting = nextStep(application("Applied", { followUp: 7 }), true, now);
    expect(waiting).toMatchObject({ step: "wait", label: "Follow up on Dec 30", late: false });
  });

  it("puts a follow-up that is due before anything else", () => {
    for (const status of ["Applied", "OA", "Interview", "Offer"] as const) {
      expect(nextStep(application(status, { followUp: 0 }), true, now).label).toBe("Follow up today");
      expect(nextStep(application(status, { followUp: -1 }), true, now)).toMatchObject({
        label: "Follow up, 1 day late",
        late: true,
      });
    }
  });

  it("names the work each later stage brings", () => {
    const at = (status: ApplicationStatus) => nextStep(application(status), true, now);
    expect(at("OA").label).toBe("Do the assessment");
    expect(at("Interview").href).toBe("/applications/7/brief");
    expect(at("Offer").label).toBe("Answer the offer");
    expect(at("Rejected").step).toBe("closed");
    expect(at("Ghosted").step).toBe("closed");
  });

  it("has something to say at every stage", () => {
    for (const status of STATUSES) {
      expect(nextStep(application(status), true, now).label).not.toBe("");
    }
  });
});
