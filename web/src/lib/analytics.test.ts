import { describe, expect, it } from "vitest";

import { SHOWN, percent, resultOf, resumeLabel, toShown } from "./analytics";
import type { SentApplication } from "./api/types";

const row = (over: Partial<SentApplication>): SentApplication => ({
  application_id: 1,
  sample: false,
  company: "A",
  role: "B",
  status: "Applied",
  applied_at: "2026-06-01T00:00:00Z",
  furthest: "Applied",
  outcome: "waiting",
  days_to_reply: null,
  version_id: null,
  master_id: null,
  master_name: null,
  resume_kind: "none",
  ...over,
});

describe("percent", () => {
  it("is withheld for a handful of applications", () => {
    expect(percent(1, 2)).toBeNull();
    expect(percent(3, 6)).toBe("50%");
    expect(percent(0, 0)).toBeNull();
  });
});

describe("resultOf", () => {
  it("says how far a closed application got", () => {
    expect(resultOf(row({ status: "Rejected" }), 30)).toBe("Rejected");
    expect(resultOf(row({ status: "Rejected", furthest: "Interview" }), 30)).toBe(
      "Rejected after an interview",
    );
    expect(resultOf(row({ status: "Ghosted" }), 30)).toBe("No reply");
  });
  it("separates waiting from silence", () => {
    expect(resultOf(row({}), 30)).toBe("Waiting");
    expect(resultOf(row({ outcome: "no_reply" }), 30)).toBe("No reply in 30 days");
  });
});

describe("resumeLabel", () => {
  it("names what was sent", () => {
    expect(resumeLabel({ kind: "tailored", master_name: "Main" })).toBe("Tailored from Main");
    expect(resumeLabel({ kind: "none", master_name: null })).toBe("No resume linked");
  });
});

describe("the applications behind a number", () => {
  it("counts a rejection after an interview as a reply, forward and an interview", () => {
    const rejected = row({ status: "Rejected", furthest: "Interview", outcome: "replied" });
    const counts = Object.entries(SHOWN).filter(([, s]) => s.has(rejected));
    expect(counts.map(([key]) => key)).toEqual(["replied", "advanced", "interviewed"]);
  });

  it("only knows its own names", () => {
    expect(toShown("replied")).toBe("replied");
    for (const other of ["sent", "", undefined, ["replied"]]) expect(toShown(other)).toBeNull();
  });
});
