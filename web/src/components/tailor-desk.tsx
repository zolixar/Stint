"use client";

import Link from "next/link";
import { useMemo, useRef, useState, useTransition, type ReactNode } from "react";

import { createVersion } from "@/app/actions";
import { Chip } from "@/components/chip";
import { ActionForm, FormError, SaveBar, SubmitButton } from "@/components/forms";
import { InlineDiff, ProofDiff } from "@/components/proof-diff";
import type { Resume, TailoringStatus, TailorProposal } from "@/lib/api/types";
import { SAME_AS_MASTER, describeDiff } from "@/lib/diff-text";
import { keywordPattern } from "@/lib/keywords";
import { applyAccepted, suggester } from "@/lib/tailoring";

function resumePlainText(r: Resume): string {
  const parts: string[] = [
    r.basics.label ?? "",
    r.basics.summary ?? "",
    ...(r.experience ?? []).flatMap((e) => [
      e.position,
      ...(e.highlights ?? []).flatMap((h) => [h.text, ...(h.tags ?? [])]),
    ]),
    ...(r.projects ?? []).flatMap((p) => [
      p.name,
      p.description ?? "",
      ...(p.keywords ?? []),
      ...(p.highlights ?? []).flatMap((h) => [h.text, ...(h.tags ?? [])]),
    ]),
    ...(r.education ?? []).flatMap((e) => [e.area, ...(e.courses ?? [])]),
    ...(r.volunteering ?? []).flatMap((v) => [
      v.position,
      ...(v.highlights ?? []).flatMap((h) => [h.text, ...(h.tags ?? [])]),
    ]),
    ...(r.skills ?? []).flatMap((s) => s.keywords ?? []),
  ];
  return parts.join("\n");
}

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
  haveKeywords = [],
  asked,
}: {
  ranked: TailorProposal;
  status: TailoringStatus;
  suggest: () => Promise<{ proposal?: TailorProposal; failure?: string }>;
  masterId: number;
  applicationId: number;
  haveKeywords?: string[];
  asked: ReactNode;
}) {
  const [suggested, setSuggested] = useState<TailorProposal | null>(null);
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, start] = useTransition();
  const [changeCursor, setChangeCursor] = useState(-1);
  const proofRef = useRef<HTMLDivElement>(null);

  const use = (next: TailorProposal | null) => {
    setSuggested(next);
    setAccepted(new Set(next?.edits.map((e) => e.path)));
    setFailure(null);
    setChangeCursor(-1); // other changes, so start from the first one again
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
    setChangeCursor(-1);
  };

  const proposal = suggested ?? ranked;
  const { resume, diff } = useMemo(() => applyAccepted(proposal, accepted), [proposal, accepted]);
  const json = useMemo(() => JSON.stringify(resume), [resume]);
  const summary = describeDiff(diff.stats);
  const droppedKeywords = useMemo(() => {
    if (haveKeywords.length === 0) return [];
    const baseText = resumePlainText(proposal.diff.base);
    const text = resumePlainText(resume);
    return haveKeywords.filter((kw) => {
      const re = keywordPattern(kw);
      return re.test(baseText) && !re.test(text);
    });
  }, [haveKeywords, proposal.diff.base, resume]);

  /** From the keyboard, or with less motion, the page is there at once. */
  const jumpChange = (delta: 1 | -1, fromKeyboard: boolean) => {
    const nodes = proofRef.current?.querySelectorAll<HTMLElement>('[data-diff-change="true"]');
    if (!nodes || nodes.length === 0) return;
    const next =
      changeCursor < 0
        ? delta > 0
          ? 0
          : nodes.length - 1
        : (changeCursor + delta + nodes.length) % nodes.length;
    setChangeCursor(next);
    const still = fromKeyboard || matchMedia("(prefers-reduced-motion: reduce)").matches;
    nodes[next].scrollIntoView({ behavior: still ? "instant" : "smooth", block: "center" });
  };

  return (
    <ActionForm
      action={createVersion}
      onReset={() => use(null)}
      className="mt-7"
      aria-label="New version"
      statusInBar
    >
      <input type="hidden" name="master_id" value={masterId} />
      <input type="hidden" name="job_application_id" value={applicationId} />
      <input type="hidden" name="tailored_json" value={json} />

      <div className="grid max-w-7xl gap-5 lg:grid-cols-2">
        {asked}
        <section aria-labelledby="wording" className="card p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 id="wording" className="title-card">
              Help with the wording
            </h2>
            {suggested && <span className="chip">{suggested.model}</span>}
          </div>
          {suggested ? (
            <>
              <p className="mt-2 text-sm text-ink-muted">
                {suggested.model} made {suggested.edits.length || "no"}{" "}
                {suggested.edits.length === 1 ? "suggestion" : "suggestions"} that kept to your facts
                {suggested.rejected.length > 0 &&
                  `, and Stint blocked ${suggested.rejected.length} that didn't`}
                .
              </p>
              <button type="button" className="btn mt-4" onClick={() => use(null)}>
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
        <section aria-labelledby="edits" className="card mt-6 max-w-5xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="edits" className="title-card">
              Suggested wording
            </h2>
            <span className="chip">
              {accepted.size} / {suggested.edits.length} used
            </span>
          </div>
          <p className="mt-1 text-sm text-ink-muted">Untick any suggestion you don&apos;t want to keep.</p>
          <ul className="mt-4 space-y-3">
            {suggested.edits.map((e) => {
              const on = accepted.has(e.path);
              return (
                <li
                  key={e.path}
                  className={`rounded-row border border-edge p-4 ${on ? "" : "opacity-70"}`}
                >
                  <label className="flex cursor-pointer gap-3.5">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => toggle(e.path)}
                      className="mt-1 size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block leading-relaxed text-ink">
                        <InlineDiff before={e.before} after={e.after} />
                      </span>
                      <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                        {e.reason && <span>{e.reason}</span>}
                        {/* Without the suggestion this line is unchanged, so the proof has no mark to go to. */}
                        {on && (
                          <a href={`#diff-${e.bullet_id ?? "summary"}`} className="link">
                            See in proof ↓
                          </a>
                        )}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {suggested && suggested.rejected.length > 0 && (
        <section aria-labelledby="rejected" className="card mt-6 max-w-5xl p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 id="rejected" className="title-card">
              Blocked by Stint
            </h2>
            <span className="chip">{suggested.rejected.length} blocked</span>
          </div>
          <p className="mt-1 text-sm text-ink-muted">
            These said something your resume doesn&apos;t, so your own wording stays.
          </p>
          <ul className="mt-4 divide-y divide-hairline">
            {suggested.rejected.map((r) => (
              <li key={r.path} className="py-3 first:pt-0 last:pb-0">
                <del className="mark-del">{r.proposed}</del>
                <span className="mt-1 block text-xs text-ink-muted">
                  {r.violations.map((v) => v.message).join(" ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="proof" className="mt-8 max-w-7xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="proof" className="title-card">
              What changes
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              {suggested
                ? "What moves, what's left out, and the wording you accepted."
                : summary === SAME_AS_MASTER
                  ? "Nothing: your resume already has what this job asks for first."
                  : "What fits the job best moved to the top. Nothing is reworded or left out."}
            </p>
          </div>
          {summary !== SAME_AS_MASTER && (
            <div className="flex items-center gap-2" role="group" aria-label="Jump between changes">
              <button type="button" className="capsule" onClick={(e) => jumpChange(-1, e.detail === 0)}>
                Prev change
              </button>
              <button type="button" className="capsule" onClick={(e) => jumpChange(1, e.detail === 0)}>
                Next change
              </button>
            </div>
          )}
        </div>
        {droppedKeywords.length > 0 && (
          <div
            role="status"
            className="card mt-4 flex flex-wrap items-center gap-2 px-4 py-3 text-sm"
          >
            <Chip mark="attention">Note</Chip>
            <span>Left out of this version: {droppedKeywords.join(", ")}.</span>
          </div>
        )}
        <div ref={proofRef} className="mt-5">
          <ProofDiff diff={diff} baseLabel="Your full resume" targetLabel="The version for this job" />
        </div>
      </section>

      <SaveBar width="max-w-7xl">
        <p className="text-sm font-medium text-ink-muted">{summary}.</p>
        <div className="flex flex-wrap gap-2">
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
    <Link href="/settings" className="link">
      {label}
    </Link>
  );
  if (suggester(status) === "keywords") {
    return (
      <p className="mt-2 text-sm text-ink-muted">
        An AI model can also suggest small changes to your sentences, and you approve each one.{" "}
        {settings("Turn this on in Settings")}.
      </p>
    );
  }
  if (!status.ready) {
    return (
      <p className="mt-2 text-sm text-ink-muted">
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
      <p className="mt-2 text-sm text-ink-muted">
        {online ? (
          <>
            This sends the job description and your summary, jobs, projects and skills to{" "}
            <strong className="font-semibold text-ink">{status.openai_host ?? "the API"}</strong>. Your name and
            contact details stay here. It may cost you a little.
          </>
        ) : (
          <>
            <strong className="font-semibold text-ink">{status.ollama_model}</strong> runs on this Mac, so
            nothing is sent anywhere. It can take a minute or two.
          </>
        )}
      </p>
      <button type="button" className="btn mt-4" onClick={onAsk} disabled={asking} aria-busy={asking}>
        {asking ? "Reading the job…" : "Suggest better wording"}
      </button>
    </>
  );
}
