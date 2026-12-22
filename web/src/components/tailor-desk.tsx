"use client";

import { useActionState, useMemo, useState } from "react";

import { saveTailoredVersion } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { InlineDiff, ProofDiff } from "@/components/proof-diff";
import type { ResumeDiff, TailoringStatus, TailorProposal } from "@/lib/api/types";
import { describeDiff } from "@/lib/diff-text";

type DeskProps = { masterId: number; applicationId: number; company: string };

export function ApiTailoring({
  config,
  generateAction,
  ...desk
}: DeskProps & {
  config: TailoringStatus;
  generateAction: () => Promise<{ proposal?: TailorProposal; failure?: string }>;
}) {
  const [result, submit] = useActionState(generateAction, null);
  if (result?.proposal) return <TailorDesk {...desk} proposal={result.proposal} />;

  return (
    <form action={submit} className="mt-8 max-w-prose space-y-3">
      <h2 className="font-serif text-xl font-semibold">{config.model}</h2>
      <p className="text-graphite">
        Generating a proposal sends the job description and a resume outline to{" "}
        <strong className="text-ink">{config.api_host}</strong>. The outline includes your summary,
        employers, dates, bullets, projects and skills. API usage may incur charges.
      </p>
      {config.api_key_set ? (
        <SubmitButton pending="Generating proposal…">Generate with API</SubmitButton>
      ) : (
        <p className="border-l-2 border-amber px-3 py-1 text-sm text-amber">
          Add your key to <code>STINT_OPENAI_API_KEY</code> in <code>backend/.env</code> and
          restart Stint. You can use keyword ranking now without a key.
        </p>
      )}
      {result?.failure && <p role="alert" className="text-sm text-red-pencil">{result.failure}</p>}
    </form>
  );
}

/**
 * Interactive tailoring proof sheet: ticking or unticking suggested wording edits live-updates
 * the ProofDiff preview and change counts before saving a version.
 */
export function TailorDesk({
  proposal,
  masterId,
  applicationId,
  company,
}: DeskProps & { proposal: TailorProposal }) {
  const [accepted, setAccepted] = useState<Set<string>>(
    () => new Set(proposal.edits.map((e) => e.path)),
  );

  const toggle = (path: string) => {
    setAccepted((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const liveDiff = useMemo<ResumeDiff>(() => {
    if (accepted.size === proposal.edits.length) return proposal.diff;
    const revertedSummary =
      proposal.edits.some((e) => e.path === "basics.summary" && !accepted.has(e.path));
    const revertedBullets = new Set(
      proposal.edits
        .filter((e) => e.bullet_id && !accepted.has(e.path))
        .map((e) => e.bullet_id!),
    );

    const basics = proposal.diff.basics.map((f) =>
      f.field === "summary" && revertedSummary
        ? { ...f, status: "unchanged" as const, after: f.before }
        : f,
    );
    const entries = proposal.diff.entries.map((entry) => ({
      ...entry,
      bullets: entry.bullets.map((b) =>
        b.status === "edited" && revertedBullets.has(b.id)
          ? { ...b, status: "unchanged" as const, after: b.before }
          : b,
      ),
    }));
    const keptBullets = entries.filter((e) => e.status === "kept").flatMap((e) => e.bullets);
    const stats = {
      ...proposal.diff.stats,
      bullets_unchanged: keptBullets.filter((b) => b.status === "unchanged").length,
      bullets_edited: keptBullets.filter((b) => b.status === "edited").length,
    };
    return { ...proposal.diff, basics, entries, stats };
  }, [accepted, proposal]);

  return (
    <ActionForm action={saveTailoredVersion} className="mt-8" aria-label="Review proposal">
      <input type="hidden" name="master_id" value={masterId} />
      <input type="hidden" name="job_application_id" value={applicationId} />
      <input type="hidden" name="tailored_json" value={JSON.stringify(proposal.tailored_json)} />
      <input type="hidden" name="edits" value={JSON.stringify(proposal.edits)} />

      <p className="text-sm">
        {proposal.method === "llm"
          ? `Suggested by ${proposal.provider} (${proposal.model}), prompt ${proposal.prompt_version}.`
          : "Ranked by the job's keywords: bullets and skills reordered, nothing reworded or removed."}{" "}
        <span className="text-graphite">{describeDiff(liveDiff.stats, liveDiff)}.</span>
      </p>
      {proposal.fallback_reason && (
        <p className="mt-2 max-w-3xl text-sm text-amber">{proposal.fallback_reason}</p>
      )}

      {proposal.edits.length > 0 && (
        <section aria-labelledby="edits" className="mt-8 max-w-4xl">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="edits" className="font-serif text-xl font-semibold">
              Wording changes to approve
            </h2>
            <span className="text-sm text-graphite">
              {accepted.size} of {proposal.edits.length} accepted
            </span>
          </div>
          <p className="mt-1 text-sm text-graphite">
            Each passed the guardrails. Untick any you don&apos;t want; the proof below updates live.
          </p>
          <ul className="mt-4 space-y-4">
            {proposal.edits.map((e) => (
              <li key={e.path} className="flex gap-3">
                <input
                  type="checkbox"
                  name="accept"
                  value={e.path}
                  checked={accepted.has(e.path)}
                  onChange={() => toggle(e.path)}
                  id={`accept-${e.path}`}
                  className="mt-1.5 size-4 accent-ink"
                />
                <label htmlFor={`accept-${e.path}`} className="cursor-pointer">
                  <span className="font-serif leading-relaxed">
                    <InlineDiff before={e.before} after={e.after} />
                  </span>
                  <span className="mt-1 block text-sm text-graphite">
                    <span className="font-mono text-xs">{e.bullet_id ?? "summary"}</span>
                    {e.reason && <>: {e.reason}</>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      {proposal.rejected.length > 0 && (
        <section aria-labelledby="rejected" className="mt-8 max-w-4xl">
          <h2 id="rejected" className="font-serif text-xl font-semibold text-red-pencil">
            Blocked by the guardrails
          </h2>
          <p className="mt-1 text-sm text-graphite">
            These suggestions claimed something your master resume doesn&apos;t. They were not
            applied; the original wording stays.
          </p>
          <ul className="mt-4 space-y-3">
            {proposal.rejected.map((r) => (
              <li key={r.path}>
                <del className="mark-del font-serif">{r.proposed}</del>
                <ul className="mt-1 text-sm">
                  {r.violations.map((v, i) => (
                    <li key={i} className="text-red-pencil">
                      {v.message}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(proposal.notes.length > 0 || proposal.ignored_ids.length > 0) && (
        <ul className="mt-6 max-w-3xl space-y-1 text-sm text-graphite">
          {proposal.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          {proposal.ignored_ids.length > 0 && (
            <li>
              Ignored ids the master doesn&apos;t have:{" "}
              <span className="font-mono text-xs">{proposal.ignored_ids.join(", ")}</span>
            </li>
          )}
        </ul>
      )}

      <div className="mt-8 flex flex-wrap items-center gap-4 border-y border-rule py-4">
        <SubmitButton pending="Saving…">Save as a version for {company}</SubmitButton>
        <span className="text-sm text-graphite">
          {proposal.edits.length > 0
            ? `Preview below reflects your ${accepted.size} accepted wording ${accepted.size === 1 ? "edit" : "edits"}.`
            : "Review the proof below before saving."}
        </span>
      </div>

      <div className="mt-6">
        <ProofDiff diff={liveDiff} baseLabel="Your master resume" targetLabel="Proposed version" />
      </div>
    </ActionForm>
  );
}
