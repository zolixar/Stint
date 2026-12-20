"use client";

import { useRef, useState } from "react";

import type { ActionState } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Validated master-resume JSON editor with live syntax check and .json file import/export.
 * Preserves edits on validation errors and never touches the backend until submitted.
 */
export function MasterJsonEditor({
  action,
  masterId,
  initialName = "Master",
  initialJson = "",
  submitLabel,
  helpText,
  idPrefix,
  rows = 16,
}: {
  action: Action;
  masterId?: number;
  initialName?: string;
  initialJson?: string;
  submitLabel: string;
  helpText: string;
  idPrefix: string;
  rows?: number;
}) {
  const [name, setName] = useState(initialName);
  const [jsonText, setJsonText] = useState(initialJson);
  const [importError, setImportError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  let syntaxError: string | null = null;
  if (jsonText.trim()) {
    try {
      JSON.parse(jsonText);
    } catch (err) {
      syntaxError = err instanceof Error ? err.message : "Invalid JSON";
    }
  }

  const formatJson = () => {
    if (!jsonText.trim() || syntaxError) return;
    setJsonText(JSON.stringify(JSON.parse(jsonText), null, 2));
  };

  const exportJson = () => {
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "master-resume";
    link.href = url;
    link.download = `${slug}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    try {
      const content = await file.text();
      JSON.parse(content);
      setJsonText(content);
    } catch (err) {
      setImportError(err instanceof Error ? `Imported file isn't valid JSON: ${err.message}` : "Couldn't read file.");
    }
  };

  return (
    <ActionForm action={action} className="mt-4 space-y-4" aria-label={submitLabel}>
      {masterId !== undefined && <input type="hidden" name="master_id" value={masterId} />}
      <div className="max-w-sm">
        <label className="label" htmlFor={`${idPrefix}-name`}>
          Name
        </label>
        <input
          id={`${idPrefix}-name`}
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          className="field"
        />
      </div>

      <div>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <label className="label mb-0" htmlFor={`${idPrefix}-json`}>
            Resume JSON
          </label>
          <div className="flex flex-wrap gap-1.5">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(e) => {
                void onImport(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <button type="button" className="btn-quiet" onClick={() => fileRef.current?.click()}>
              Import .json
            </button>
            {jsonText.trim() && (
              <>
                <button type="button" className="btn-quiet" disabled={Boolean(syntaxError)} onClick={formatJson}>
                  Format
                </button>
                <button type="button" className="btn-quiet" onClick={exportJson}>
                  Export .json
                </button>
              </>
            )}
          </div>
        </div>
        <textarea
          id={`${idPrefix}-json`}
          name="structured_json"
          rows={rows}
          required
          spellCheck={false}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
          className="field font-mono text-sm"
          aria-describedby={`${idPrefix}-help`}
        />
        {syntaxError ? (
          <p role="alert" className="mt-1.5 text-sm text-red-pencil">
            JSON syntax error: {syntaxError}
          </p>
        ) : (
          <p id={`${idPrefix}-help`} className="mt-1.5 text-sm text-graphite">
            {helpText}
          </p>
        )}
        {importError && (
          <p role="alert" className="mt-1.5 text-sm text-red-pencil">
            {importError}
          </p>
        )}
      </div>

      <SubmitButton pending="Checking and saving…" disabled={Boolean(syntaxError)}>
        {submitLabel}
      </SubmitButton>
    </ActionForm>
  );
}
