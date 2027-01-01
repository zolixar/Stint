import { cookies } from "next/headers";
import Link from "next/link";

import { compileVersion, runAtsTest } from "@/app/actions";
import { Chip } from "@/components/chip";
import { ActionForm, FormError, SubmitButton } from "@/components/forms";
import { api, unwrap } from "@/lib/api/client";
import type { ATSReport, Version } from "@/lib/api/types";
import { BUILD_PROBLEM, CHECK_PROBLEM } from "@/lib/build-problem";
import { stateText, versionState } from "@/lib/version-state";

/**
 * Whether a version is only saved, built, or built and checked, and beside that the one thing to do
 * about it. Building and checking again use the version that is saved, so they never make another.
 */
export async function VersionStatus({ version, report }: { version: Version; report?: ATSReport | null }) {
  const kept = await cookies();
  const buildProblem = kept.get(BUILD_PROBLEM)?.value;
  const checkProblem = kept.get(CHECK_PROBLEM)?.value;
  const state = versionState(version, { buildProblem, checkProblem, report });
  const text = stateText(state, version.ats_problems);
  const check = `/versions/${version.id}?tab=ats`;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 text-sm">
        {state === "passed" ? (
          <>
            <Chip mark="done">{text}</Chip>
            <Link href={check} className="link">
              See the check
            </Link>
          </>
        ) : state === "warnings" ? (
          <>
            <Chip mark="attention">{text}</Chip>
            <Link href={check} className="link font-semibold">
              Review warnings
            </Link>
          </>
        ) : state === "saved" || state === "build-failed" ? (
          <>
            <p className={state === "saved" ? "text-ink" : "font-semibold text-ink"}>{text}</p>
            <BuildPdf versionId={version.id} label={state === "saved" ? "Build PDF" : "Retry build"} />
          </>
        ) : (
          <>
            <p className="text-ink">{text}</p>
            <ActionForm action={runAtsTest} aria-label="Check the PDF">
              <input type="hidden" name="version_id" value={version.id} />
              <SubmitButton quiet pending="Checking…">
                {state === "unchecked" ? "Run check" : "Retry check"}
              </SubmitButton>
            </ActionForm>
          </>
        )}
      </div>
      {(state === "saved" || state === "build-failed") && <WhyNot problem={buildProblem} />}
      {state === "check-failed" && checkProblem && (
        <p className="mt-2 max-w-prose text-sm whitespace-pre-wrap text-ink-muted">{checkProblem}</p>
      )}
    </div>
  );
}

/** What went wrong with the PDF, or what would: without Typst there is no point in trying again. */
async function WhyNot({ problem }: { problem?: string }) {
  const tools = await unwrap(api.GET("/api/system/tools")).catch(() => []);
  const typst = tools.find((t) => t.name === "typst");
  if (typst && !typst.available) {
    return (
      <p className="mt-3 max-w-prose rounded-row bg-surface px-4 py-3 text-sm text-alert">
        It needs a free tool called Typst, which isn&apos;t installed.{" "}
        <Link href="/settings#tools" className="link font-semibold">
          How to install it
        </Link>
      </p>
    );
  }
  return problem ? <FormError>{problem}</FormError> : null;
}

export function BuildPdf({
  versionId,
  label,
  quiet = false,
}: {
  versionId: number;
  label: string;
  quiet?: boolean;
}) {
  return (
    <ActionForm action={compileVersion} aria-label="Build the PDF">
      <input type="hidden" name="version_id" value={versionId} />
      <SubmitButton quiet={quiet} pending="Building the PDF…">
        {label}
      </SubmitButton>
    </ActionForm>
  );
}
