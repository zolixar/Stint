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

  // A file dropped beside the box would otherwise replace the page with the file.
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
                <span className="text-sm text-graphite">What you typed isn&apos;t saved.</span>
                <button type="button" className="btn-quiet" autoFocus onClick={() => setLeaving(false)}>
                  Keep editing
                </button>
                <button type="button" className="btn-quiet" onClick={() => show(null)}>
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
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        // Also fires on the way from the box to the text in it.
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={onDrop}
        className={`mt-8 border border-dashed px-6 py-14 text-center ${
          over ? "border-blue-pencil bg-blue-wash" : "border-graphite bg-sheet"
        }`}
      >
        <p className="font-serif text-xl font-semibold">Drop your resume here as a PDF</p>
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
        <p id={hint} className="mt-4 text-sm text-graphite">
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
      {error && <FormError>{error}</FormError>}
      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          className="btn-quiet"
          onClick={() => show({ draft: blankDraft(), unplaced: [] })}
        >
          Type it in instead
        </button>
        <p className="text-sm text-graphite">A resume you saved from Stint as a .json file works too.</p>
      </div>
    </div>
  );
}

function Unplaced({ lines }: { lines: string[] }) {
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  return (
    <section aria-labelledby="unplaced" className="mb-10 max-w-3xl border-l-2 border-amber pl-4">
      <h2 id="unplaced" className="font-semibold">
        Stint wasn&apos;t sure where these lines go
      </h2>
      <p className="mt-0.5 text-sm text-graphite">Copy what matters into a section below.</p>
      <ul className="mt-3 space-y-1.5 font-serif">
        {lines.map((line, i) => (
          <li key={i} className="select-all">
            {line}
          </li>
        ))}
      </ul>
      <button type="button" className="btn-quiet mt-3" onClick={() => setShown(false)}>
        Done with these
      </button>
    </section>
  );
}
