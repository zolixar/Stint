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

  const open = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    start(async () => {
      if (/\.json$/i.test(file.name)) {
        try {
          setOpened({ draft: toDraft(JSON.parse(await file.text())), file: file.name, unplaced: [] });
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
      if (file.size > MAX_BYTES) {
        setError("This PDF is larger than 10 MB. Export a smaller copy.");
        return;
      }
      const form = new FormData();
      form.set("file", file);
      const res = await readResumePdf(form);
      if (res.draft) {
        setOpened({ draft: toDraft(res.draft.resume), file: file.name, unplaced: res.draft.unplaced });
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
            <button type="button" className="btn-quiet" onClick={() => setOpened(null)}>
              {opened.file ? "Choose another file" : "Import a PDF instead"}
            </button>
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
          onReset={() => setOpened(null)}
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
        onDragLeave={() => setOver(false)}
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
          onClick={() => setOpened({ draft: blankDraft(), unplaced: [] })}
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
