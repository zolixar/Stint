"use client";

import { useRef, useState } from "react";

import { ProofDiff, countChanges } from "@/components/proof-diff";
import type { ResumeDiff } from "@/lib/api/types";

/** The comparison with a way through it: what to show, and a step from change to change. */
export function Proof({
  diff,
  baseLabel,
  targetLabel,
}: {
  diff: ResumeDiff;
  baseLabel?: string;
  targetLabel?: string;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [at, setAt] = useState(-1);
  const [note, setNote] = useState("");
  // Another selection of suggestions is another list of changes, so it starts from the first again.
  const [shown, setShown] = useState(diff);
  if (shown !== diff) {
    setShown(diff);
    setAt(-1);
    setNote("");
  }
  const total = countChanges(diff);

  /** From the keyboard, or with less motion, the page is there at once. The button keeps the focus. */
  const go = (by: 1 | -1, fromKeyboard: boolean) => {
    const rows = paper.current?.querySelectorAll<HTMLElement>('[data-diff-change="true"]');
    if (!rows?.length) return;
    const next = at < 0 ? (by > 0 ? 0 : rows.length - 1) : (at + by + rows.length) % rows.length;
    for (const row of rows) delete row.dataset.current;
    rows[next].dataset.current = "true";
    setAt(next);
    setNote(rows[next].querySelector(".margin-note")?.textContent ?? "");
    const still = fromKeyboard || matchMedia("(prefers-reduced-motion: reduce)").matches;
    rows[next].scrollIntoView({ behavior: still ? "instant" : "smooth", block: "center" });
  };

  return (
    <>
    <details className="mb-3 text-sm text-ink-muted">
      <summary className="w-fit cursor-pointer font-medium">What the marks mean</summary>
      <ul className="mt-2 space-y-1">
        <li>
          <del className="mark-del">Red and crossed out</del>: in your full resume, left out here.
        </li>
        <li>
          <ins className="mark-ins">Green and underlined</ins>: wording that is new here.
        </li>
        <li>The notes say what moved, and from where.</li>
      </ul>
    </details>
    <ProofDiff
      ref={paper}
      diff={diff}
      baseLabel={baseLabel}
      targetLabel={targetLabel}
      onlyChanges={onlyChanges}
      tools={
        total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <label className="capsule">
              <input
                type="checkbox"
                checked={onlyChanges}
                onChange={(e) => setOnlyChanges(e.target.checked)}
                className="size-3.5"
              />
              Changes only
            </label>
            <div className="flex items-center gap-2" role="group" aria-label="Step through the changes">
              <p aria-live="polite" className="mr-1 tabular">
                {at < 0 ? (total === 1 ? "1 change" : `${total} changes`) : `Change ${at + 1} of ${total}`}
                {note && <span className="sr-only">: {note}</span>}
              </p>
              <button type="button" className="capsule" onClick={(e) => go(-1, e.detail === 0)}>
                Previous
              </button>
              <button type="button" className="capsule" onClick={(e) => go(1, e.detail === 0)}>
                Next
              </button>
            </div>
          </div>
        )
      }
    />
    </>
  );
}
