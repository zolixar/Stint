"use client";

import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";

import { createVersion } from "@/app/actions";
import { ActionForm, FormError, SaveBar, SubmitButton } from "@/components/forms";
import { InlineDiff, ProofDiff } from "@/components/proof-diff";
import type { TailoringStatus, TailorProposal } from "@/lib/api/types";
import { SAME_AS_MASTER, describeDiff } from "@/lib/diff-text";
import { applyAccepted, suggester } from "@/lib/tailoring";

/**
 * Where a version gets made: what the job asks for, wording suggestions if you want them, and
 * the marked-up proof, which follows every suggestion you tick or untick.
 */
export function TailorDesk({
  ranked,
  status,
  suggest,
  masterId,
  applicationId,
  asked,
}: {
  ranked: TailorProposal;
  status: TailoringStatus;
  suggest: () => Promise<{ proposal?: TailorProposal; failure?: string }>;
  masterId: number;
  applicationId: number;
  asked: ReactNode;
}) {
  const [suggested, setSuggested] = useState<TailorProposal | null>(null);
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, start] = useTransition();

  const use = (next: TailorProposal | null) => {
    setSuggested(next);
    setAccepted(new Set(next?.edits.map((e) => e.path)));
    setFailure(null);
  };
  const ask = () =>
    start(async () => {
      const res = await suggest();
      if (res.proposal) use(res.proposal);
      else setFailure(res.failure ?? "The suggestions didn't arrive.");
    });
  const toggle = (path: string) => {
    const next = new Set(accepted);
    if (!next.delete(path)) next.add(path);
    setAccepted(next);
  };

  const proposal = suggested ?? ranked;
  const { resume, diff } = applyAccepted(proposal, accepted);
  const summary = describeDiff(diff.stats);

  return (
    <ActionForm
      action={createVersion}
      onReset={() => use(null)}
      className="mt-8"
      aria-label="New version"
      statusInBar
    >
      <input type="hidden" name="master_id" value={masterId} />
      <input type="hidden" name="job_application_id" value={applicationId} />
      <input type="hidden" name="tailored_json" value={JSON.stringify(resume)} />

      <div className="grid max-w-7xl gap-x-14 gap-y-8 border-y border-rule py-6 lg:grid-cols-2">
        {asked}
        <section aria-labelledby="wording">
          <h2 id="wording" className="font-serif text-xl font-semibold">
            Help with the wording
          </h2>
          {suggested ? (
            <>
              <p className="mt-2 text-graphite">
                {suggested.model} made {suggested.edits.length || "no"}{" "}
                {suggested.edits.length === 1 ? "suggestion" : "suggestions"} that kept to your facts
                {suggested.rejected.length > 0 &&
                  `, and Stint blocked ${suggested.rejected.length} that didn't`}
                .
              </p>
              <button type="button" className="btn-quiet mt-3" onClick={() => use(null)}>
                Go back to my wording
              </button>
            </>
          ) : (
            <Offer status={status} asking={asking} onAsk={ask} />
          )}
          {failure && <FormError>{failure}</FormError>}
        </section>
      </div>

      {suggested && suggested.edits.length > 0 && (
        <section aria-labelledby="edits" className="mt-10 max-w-4xl">
          <h2 id="edits" className="font-serif text-xl font-semibold">
            Suggested wording
          </h2>
          <p className="mt-1 text-graphite">
            Untick what you don&apos;t want. {accepted.size} of {suggested.edits.length} will be used.
          </p>
          <ul className="mt-4 space-y-4">
            {suggested.edits.map((e) => (
              <li key={e.path}>
                <label className="flex cursor-pointer gap-3">
                  <input
                    type="checkbox"
                    checked={accepted.has(e.path)}
                    onChange={() => toggle(e.path)}
                    className="mt-1.5 size-4 shrink-0 accent-ink"
                  />
                  <span>
                    <span className="font-serif leading-relaxed">
                      <InlineDiff before={e.before} after={e.after} />
                    </span>
                    {e.reason && <span className="mt-0.5 block text-sm text-graphite">{e.reason}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      {suggested && suggested.rejected.length > 0 && (
        <section aria-labelledby="rejected" className="mt-10 max-w-4xl">
          <h2 id="rejected" className="font-serif text-xl font-semibold">
            Blocked by Stint
          </h2>
          <p className="mt-1 text-graphite">
            These said something your resume doesn&apos;t, so your own wording stays.
          </p>
          <ul className="mt-4 space-y-3">
            {suggested.rejected.map((r) => (
              <li key={r.path}>
                <del className="mark-del font-serif">{r.proposed}</del>
                <span className="mt-0.5 block text-sm text-graphite">
                  {r.violations.map((v) => v.message).join(" ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="proof" className="mt-10 max-w-7xl">
        <h2 id="proof" className="font-serif text-xl font-semibold">
          What changes
        </h2>
        <p className="mt-1 text-graphite">
          {suggested
            ? "What moves, what's left out, and the wording you accepted."
            : summary === SAME_AS_MASTER
              ? "Nothing: your resume already has what this job asks for first."
              : "What fits the job best moved to the top. Nothing is reworded or left out."}
        </p>
        <div className="mt-5">
          <ProofDiff diff={diff} baseLabel="Your full resume" targetLabel="The version for this job" />
        </div>
      </section>

      <SaveBar width="max-w-7xl">
        <p className="text-sm text-graphite">{summary}.</p>
        {/* The one Enter presses comes first; on the page it is on the right. */}
        <div className="flex flex-row-reverse flex-wrap gap-2">
          <SubmitButton pending="Building the PDF…">Save this version</SubmitButton>
          {summary !== SAME_AS_MASTER && (
            <SubmitButton quiet pending="Building the PDF…" name="unchanged" value="1">
              Save my resume unchanged
            </SubmitButton>
          )}
        </div>
      </SaveBar>
    </ActionForm>
  );
}

/** Asking for suggestions, with what that sends and where. */
function Offer({
  status,
  asking,
  onAsk,
}: {
  status: TailoringStatus;
  asking: boolean;
  onAsk: () => void;
}) {
  const settings = (label: string) => (
    <Link href="/settings" className="text-blue-pencil">
      {label}
    </Link>
  );
  if (suggester(status) === "keywords") {
    return (
      <p className="mt-2 text-graphite">
        An AI model can also suggest small changes to your sentences, and you approve each one.{" "}
        {settings("Turn this on in Settings")}.
      </p>
    );
  }
  if (!status.ready) {
    return (
      <p className="mt-2 text-graphite">
        An AI model can also suggest small changes to your sentences, and you approve each one.{" "}
        {status.provider === "openai"
          ? settings("Add your OpenAI key in Settings")
          : settings("Set up a model in Settings")}
        .
      </p>
    );
  }
  const online = status.provider === "openai";
  return (
    <>
      <p className="mt-2 text-graphite">
        {online ? (
          <>
            This sends the job description and your summary, jobs, projects and skills to{" "}
            <strong className="font-semibold text-ink">{status.openai_host ?? "the API"}</strong>. Your name and
            contact details stay here. It may cost you a little.
          </>
        ) : (
          <>
            {status.ollama_model} runs on this Mac, so nothing is sent anywhere. It can take a minute
            or two.
          </>
        )}
      </p>
      <button type="button" className="btn-quiet mt-3" onClick={onAsk} disabled={asking} aria-busy={asking}>
        {asking ? "Reading the job…" : "Suggest better wording"}
      </button>
    </>
  );
}
