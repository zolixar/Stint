import type { ATSReport, Version } from "@/lib/api/types";
import { plural } from "@/lib/format";

/** Saved, built and checked are three things. Only the last one says software can read the PDF. */
export type VersionState =
  | "saved"
  | "build-failed"
  | "unchecked"
  | "check-failed"
  | "warnings"
  | "passed";

type Facts = Pick<Version, "pdf_sha256" | "has_ats_report" | "ats_passed" | "ats_problems">;

export function versionState(
  version: Facts,
  /** What just went wrong, and the check itself where the page has it. */
  more: { buildProblem?: string; checkProblem?: string; report?: Pick<ATSReport, "engines"> | null } = {},
): VersionState {
  if (!version.pdf_sha256) return more.buildProblem ? "build-failed" : "saved";
  if (more.checkProblem) return "check-failed";
  if (!version.has_ats_report) return "unchecked";
  // No program opened it: that says nothing about the text.
  if (more.report && !more.report.engines.some((e) => e.status === "ok")) return "check-failed";
  return version.ats_passed && !version.ats_problems ? "passed" : "warnings";
}

export function stateText(state: VersionState, problems: number | null): string {
  switch (state) {
    case "saved":
      return "Version saved. Build the PDF to download it.";
    case "build-failed":
      return "Your version is safe. The PDF couldn't be built.";
    case "unchecked":
      return "PDF ready. Readability hasn't been checked.";
    case "check-failed":
      return "PDF ready. The check couldn't finish.";
    case "warnings":
      return `PDF built. Review ${plural(problems ?? 1, "warning")}.`;
    case "passed":
      return "PDF text checks passed.";
  }
}
