"use client";

import Link from "next/link";
import { useMemo, useRef, useState, useTransition, type ReactNode } from "react";

import { createVersion } from "@/app/actions";
import { Chip } from "@/components/chip";
import { ActionForm, FormError, SaveBar, SubmitButton } from "@/components/forms";
import { Proof } from "@/components/proof";
import { InlineDiff } from "@/components/proof-diff";
import type { Resume, TailoringStatus, TailorProposal } from "@/lib/api/types";
import { SAME_AS_MASTER, describeDiff, describeOrder } from "@/lib/diff-text";
import { plural } from "@/lib/format";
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

const orderOf = (p: TailorProposal) => describeOrder(p.diff.stats);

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
  /** Counts what would make an answer come too late: another question, or saving. */
  const turn = useRef(0);

  /** None of the new wording is used until you say so, sentence by sentence. */
  const use = (next: TailorProposal | null) => {
    setSuggested(next);
    setAccepted(new Set());
    setFailure(null);
  };
  const ask = () =>
    start(async () => {
      const mine = ++turn.current;
      const res = await suggest();
      if (mine !== turn.current) return;
      if (res.proposal) use(res.proposal);
      else setFailure(res.failure ?? "The suggestions didn't arrive.");
    });
  const toggle = (path: string) => {
    const next = new Set(accepted);
    if (!next.delete(path)) next.add(path);
    setAccepted(next);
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

  return (
    <ActionForm
      action={createVersion}
      check={() => {
        turn.current++; // what is saved is what the page shows now
        return true;
      }}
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
                {suggested.edits.length === 1 ? "suggestion" : "suggestions"} for the wording. Nothing is used until
                you choose it below.
              </p>
              {orderOf(suggested) !== orderOf(ranked) && (
                <p className="mt-2 text-sm text-ink">
                  <strong className="font-semibold">It also changed the order:</strong> {orderOf(suggested)}. You see
                  each of these under What changes.
                </p>
              )}
              <button type="button" className="btn mt-4" onClick={() => use(null)}>
                Use keyword ordering only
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
            <button
              type="button"
              className="link text-sm"
              onClick={() =>
                setAccepted(accepted.size > 0 ? new Set() : new Set(suggested.edits.map((e) => e.path)))
              }
            >
              {accepted.size > 0 ? "Use none" : "Use all"}
            </button>
          </div>
          <p className="mt-1 text-sm text-ink-muted" role="status">
            <strong className="font-semibold text-ink tabular">
              {accepted.size} of {plural(suggested.edits.length, "wording change")} selected.
            </strong>{" "}
            Choose the edits you want. Everything else keeps your wording.
          </p>
          <ul className="mt-4 space-y-3">
            {suggested.edits.map((e) => {
              const on = accepted.has(e.path);
              return (
                <li key={e.path} className={`rounded-row border p-4 ${on ? "border-control bg-surface" : "border-edge"}`}>
                  <p className="leading-relaxed text-ink">
                    <InlineDiff before={e.before} after={e.after} />
                  </p>
                  {e.reason && <p className="mt-1.5 text-sm text-ink-muted">{e.reason}</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                    <label className="capsule">
                      <input type="checkbox" checked={on} onChange={() => toggle(e.path)} />
                      Use this wording
                    </label>
                    {/* Without the suggestion this line is unchanged, so the proof has no mark to go to. */}
                    {on && (
                      <a href={`#diff-${e.bullet_id ?? "summary"}`} className="link">
                        See in proof ↓
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {suggested && suggested.rejected.length > 0 && (
        <details className="card mt-6 max-w-5xl p-6">
          <summary className="cursor-pointer text-sm font-semibold">
            {plural(suggested.rejected.length, "suggestion")} blocked by Stint
          </summary>
          <p className="mt-2 text-sm text-ink-muted">
            These said something your resume doesn&apos;t, so your own wording stays and they can&apos;t be used.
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
        </details>
      )}

      <section aria-labelledby="proof" className="mt-8 max-w-7xl">
        <h2 id="proof" className="title-card">
          What changes
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          {summary === SAME_AS_MASTER
            ? "Nothing: this is your full resume as it is."
            : suggested
              ? "What moves, what is left out of this version, and the wording you chose."
              : "What fits the job best moved to the top. Nothing is reworded or left out."}
        </p>
        {droppedKeywords.length > 0 && (
          <div
            role="status"
            className="card mt-4 flex flex-wrap items-center gap-2 px-4 py-3 text-sm"
          >
            <Chip mark="attention">Note</Chip>
            <span>Left out of this version: {droppedKeywords.join(", ")}.</span>
          </div>
        )}
        <div className="mt-5">
          <Proof diff={diff} baseLabel="Your full resume" targetLabel="The version for this job" />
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
        {asking ? "Waiting for suggestions…" : "Suggest better wording"}
      </button>
      {asking && (
        <p role="status" className="mt-2 text-xs text-ink-muted">
          This can take a while. You can save what you see now instead; then the answer is ignored.
        </p>
      )}
    </>
  );
}
