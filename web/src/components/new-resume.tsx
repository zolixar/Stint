"use client";

import { useEffect, useId, useRef, useState, useTransition, type DragEvent } from "react";

import { createMaster, readResumePdf } from "@/app/actions";
import { FormError } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { ResumeEditor } from "@/components/resume-editor";
import { blankDraft, toDraft, type Draft } from "@/lib/resume-draft";

const MAX_BYTES = 10_000_000;

type Opened = { draft: Draft; file?: string; unplaced: string[] };

/** Start with the PDF you have or a blank form. Either way you end up in the same editor. */
export function NewResume({ blank, back }: { blank: boolean; back: { href: string; label: string } }) {
  const [opened, setOpened] = useState<Opened | null>(() =>
    blank ? { draft: blankDraft(), unplaced: [] } : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [reading, start] = useTransition();
  const [over, setOver] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();

  useEffect(() => {
    const stay = (e: Event) => e.preventDefault();
    window.addEventListener("dragover", stay);
    window.addEventListener("drop", stay);
    return () => {
      window.removeEventListener("dragover", stay);
      window.removeEventListener("drop", stay);
    };
  }, []);

  const show = (next: Opened | null) => {
    setOpened(next);
    setError(null);
    setDirty(false);
    setLeaving(false);
  };

  const open = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    start(async () => {
      const json = /\.json$/i.test(file.name);
      if (file.size > MAX_BYTES) {
        setError(
          json
            ? "This .json file is larger than 10 MB, so it isn't a resume from Stint."
            : "This PDF is larger than 10 MB. Export a smaller copy.",
        );
        return;
      }
      if (json) {
        try {
          show({ draft: toDraft(JSON.parse(await file.text())), file: file.name, unplaced: [] });
        } catch {
          setError("This .json file is damaged. Save it from Stint again, or import a PDF.");
        }
        return;
      }
      if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
        setError(
          "Stint reads PDFs. In Word, Pages or Google Docs, export your resume as a PDF, then choose that file.",
        );
        return;
      }
      const form = new FormData();
      form.set("file", file);
      const res = await readResumePdf(form);
      if (res.draft) {
        show({ draft: toDraft(res.draft.resume), file: file.name, unplaced: res.draft.unplaced });
      } else {
        setError(res.error ?? "Stint couldn't read this PDF. You can type your resume in instead.");
      }
    });
  };

  if (opened) {
    return (
      <>
        <PageHeader
          back={back}
          title={opened.file ? "Check what Stint read" : "Type in your resume"}
          actions={
            leaving ? (
              <div role="group" aria-label="Leave without saving" className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-ink-muted">What you typed isn&apos;t saved.</span>
                <button type="button" className="btn-quiet" autoFocus onClick={() => setLeaving(false)}>
                  Keep editing
                </button>
                <button type="button" className="btn-danger" onClick={() => show(null)}>
                  Discard it
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn-quiet"
                onClick={() => (dirty ? setLeaving(true) : show(null))}
              >
                {opened.file ? "Choose another file" : "Import a PDF instead"}
              </button>
            )
          }
        >
          {opened.file ? (
            <>
              This is <strong className="font-semibold text-ink">{opened.file}</strong>, read on this Mac.
              Compare it with the original, dates above all, then save it.
            </>
          ) : (
            "Only your name and email are needed to save. You can add the rest later."
          )}
        </PageHeader>
        <ResumeEditor
          action={createMaster}
          initial={opened.draft}
          checkNow={Boolean(opened.file)}
          onReset={() => show(null)}
          onDirty={setDirty}
          onEdit={() => setLeaving(false)}
        >
          {opened.unplaced.length > 0 && <Unplaced lines={opened.unplaced} />}
        </ResumeEditor>
      </>
    );
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    open(e.dataTransfer.files[0]);
  };

  return (
    <div className="max-w-3xl">
      <PageHeader back={back} title="Add your resume">
        Your full resume holds everything you&apos;ve done. Stint makes a shorter, better matched version
        from it for each job, so more is better here.
      </PageHeader>
      <div className={`card-glass mt-8 p-5 ${over ? "card-glass-accent" : ""}`}>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
          }}
          onDrop={onDrop}
          className={`rounded-[20px] border border-dashed px-6 py-14 text-center transition-colors ${
            over ? "border-brand bg-brand-tint" : "border-hair bg-ground/50"
          }`}
        >
          <span
            className="icon-tile mx-auto mb-4 size-11 rounded-[14px]"
            style={{ "--tile-c": "var(--green)" } as React.CSSProperties}
          >
            <svg aria-hidden viewBox="0 0 24 24" className="size-5 fill-none stroke-current stroke-[1.9]">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 16V4m0 0-4 4m4-4 4 4M4 16.5v1A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5v-1"
              />
            </svg>
          </span>
          <p className="heading-section">Drop your resume here as a PDF</p>
          <p className="mt-4">
            <button
              type="button"
              className="btn"
              aria-describedby={hint}
              disabled={reading}
              aria-busy={reading}
              onClick={() => input.current?.click()}
            >
              {reading ? "Reading your resume…" : "Choose a PDF"}
            </button>
          </p>
          <p id={hint} className="mt-4 text-xs text-ink-muted">
            Stint reads it on this Mac and sends it nowhere. You check everything before it&apos;s saved.
          </p>
          <input
            ref={input}
            type="file"
            accept=".pdf,application/pdf,.json,application/json"
            aria-label="Resume file"
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => {
              open(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
      </div>
      {error && <FormError>{error}</FormError>}
      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          className="btn-quiet"
          onClick={() => show({ draft: blankDraft(), unplaced: [] })}
        >
          Type it in instead
        </button>
        <p className="text-sm text-ink-muted">A resume you saved from Stint as a .json file works too.</p>
      </div>
    </div>
  );
}

function Unplaced({ lines }: { lines: string[] }) {
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  return (
    <section aria-labelledby="unplaced" className="card-glass card-glass-warn mb-8 max-w-3xl p-5">
      <div className="flex items-center gap-2">
        <span className="pill pill-amber pill-rule">Check</span>
        <h2 id="unplaced" className="heading-card">
          Stint wasn&apos;t sure where these lines go
        </h2>
      </div>
      <p className="mt-1 text-xs text-ink-muted">Copy what matters into a section below.</p>
      <ul className="mt-3 space-y-1.5 text-sm text-ink">
        {lines.map((line, i) => (
          <li key={i} className="select-all rounded-[10px] bg-ground/60 px-3 py-1.5">
            {line}
          </li>
        ))}
      </ul>
      <button type="button" className="btn-quiet mt-4" onClick={() => setShown(false)}>
        Done with these
      </button>
    </section>
  );
}
