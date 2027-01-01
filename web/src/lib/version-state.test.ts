import { describe, expect, it } from "vitest";

import { stateText, versionState } from "./version-state";

const version = (facts: Partial<Parameters<typeof versionState>[0]> = {}) => ({
  pdf_sha256: "abc",
  has_ats_report: true,
  ats_passed: true,
  ats_problems: 0,
  ...facts,
});

describe("versionState", () => {
  it("never calls an unbuilt version ready", () => {
    const saved = version({ pdf_sha256: null, has_ats_report: false, ats_passed: null, ats_problems: null });
    expect(versionState(saved)).toBe("saved");
    expect(versionState(saved, { buildProblem: "Typst is missing" })).toBe("build-failed");
  });

  it("tells a check that is missing from one that failed and one that found something", () => {
    const unchecked = version({ has_ats_report: false, ats_passed: null, ats_problems: null });
    expect(versionState(unchecked)).toBe("unchecked");
    expect(versionState(unchecked, { checkProblem: "timed out" })).toBe("check-failed");
    expect(versionState(version({ ats_passed: false, ats_problems: 2 }))).toBe("warnings");
    // Passed means no errors. A warning still deserves a look.
    expect(versionState(version({ ats_problems: 1 }))).toBe("warnings");
    expect(versionState(version())).toBe("passed");
  });

  it("doesn't judge a PDF that no program could open", () => {
    const engine = (status: "ok" | "skipped" | "error") => ({ status }) as never;
    expect(versionState(version(), { report: { engines: [engine("error"), engine("skipped")] } })).toBe("check-failed");
    expect(versionState(version(), { report: { engines: [engine("ok"), engine("skipped")] } })).toBe("passed");
  });

  it("counts the warnings", () => {
    expect(stateText("warnings", 2)).toBe("PDF built. Review 2 warnings.");
    expect(stateText("warnings", 1)).toBe("PDF built. Review 1 warning.");
  });
});
