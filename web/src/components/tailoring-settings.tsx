"use client";

import { useState, type ReactNode } from "react";

import { chooseTailoring, forgetApiKey } from "@/app/actions";
import { TextField } from "@/components/fields";
import { Chip } from "@/components/chip";
import { ActionForm, SubmitButton } from "@/components/forms";
import type { TailoringStatus } from "@/lib/api/types";
import { suggester } from "@/lib/tailoring";

type Provider = TailoringStatus["provider"];

/** Who suggests wording: nobody, OpenAI with your own key, or a model on this Mac. */
export function TailoringSettings({ status }: { status: TailoringStatus }) {
  const [choice, setChoice] = useState<Provider>(suggester(status));
  const [replacing, setReplacing] = useState(false);
  const [removedNotice, setRemovedNotice] = useState<string | null>(null);
  const askKey = status.openai_key === null || replacing;

  const option = (value: Provider, title: string, text: ReactNode, more?: ReactNode) => {
    const selected = choice === value;
    return (
      <div
        className={`rounded-row border p-4 ${selected ? "border-control bg-surface" : "border-edge"}`}
      >
        <label className="flex cursor-pointer gap-3.5">
          <input
            type="radio"
            name="provider"
            value={value}
            checked={selected}
            onChange={() => setChoice(value)}
            className="mt-1 size-4 shrink-0"
          />
          <span>
            <span className="font-semibold text-ink">{title}</span>
            <span className="mt-0.5 block max-w-prose text-sm text-ink-muted">{text}</span>
          </span>
        </label>
        {selected && more && <div className="mt-3.5 max-w-lg pl-7">{more}</div>}
      </div>
    );
  };

  return (
    <>
      <ActionForm
        action={async (prev, form) => {
          setRemovedNotice(null);
          const state = await chooseTailoring(prev, form);
          if (state?.ok) setReplacing(false);
          return state;
        }}
        aria-label="Wording suggestions"
        className="mt-5"
      >
        <fieldset className="space-y-3">
          <legend className="sr-only">Wording suggestions</legend>
          {option(
            "keywords",
            "No suggestions",
            "Stint only changes the order: what fits the job goes first. Nothing leaves this Mac.",
          )}
          {option(
            "openai",
            "OpenAI, with your own key",
            <>
              When you ask for suggestions, the job description and your summary, jobs, projects and skills go to{" "}
              <code className="code">{status.openai_host ?? "the API"}</code>, to the model{" "}
              <code className="code">{status.openai_model}</code>. Your name and contact details don&apos;t. OpenAI bills
              you for what you use.
            </>,
            askKey ? (
              <div className="flex flex-wrap items-start gap-x-2.5 gap-y-2">
                <TextField
                  className="min-w-0 flex-1 basis-64"
                  label="API key"
                  name="api_key"
                  type="password"
                  spellCheck={false}
                  placeholder="sk-…"
                  hint={
                    <>
                      {status.openai_host === "api.openai.com" && (
                        <>
                          Create one at{" "}
                          <a
                            href="https://platform.openai.com/api-keys"
                            target="_blank"
                            rel="noreferrer"
                            className="link"
                          >
                            platform.openai.com
                          </a>
                          .{" "}
                        </>
                      )}
                      Stint keeps it in this Mac&apos;s keychain.
                    </>
                  }
                />
                {replacing && status.openai_key !== null && (
                  // Below the label, in line with the field.
                  <button type="button" className="btn sm:mt-[1.5625rem]" onClick={() => setReplacing(false)}>
                    Cancel
                  </button>
                )}
              </div>
            ) : (
              <>
                <p className="text-sm text-ink-muted">
                  {status.openai_key === "app"
                    ? "Your key is saved in this Mac's keychain."
                    : "Using the key from Stint's .env file."}
                </p>
                <button type="button" className="btn mt-2.5" onClick={() => setReplacing(true)}>
                  Use another key
                </button>
              </>
            ),
          )}
          {option(
            "ollama",
            "A model on this Mac",
            "Runs in a free app called Ollama, so nothing leaves this Mac. It takes a download of several gigabytes and a fairly powerful Mac.",
            status.provider === "ollama" && status.ready ? (
              <p className="flex items-center gap-2 text-sm">
                <Chip mark="done">Running</Chip>
                <span>{status.ollama_model}</span>
              </p>
            ) : (
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-muted">
                <li>
                  Install Ollama from{" "}
                  <a
                    href="https://ollama.com/download"
                    target="_blank"
                    rel="noreferrer"
                    className="link"
                  >
                    ollama.com
                  </a>{" "}
                  and open it.
                </li>
                <li>
                  In the Terminal app, run{" "}
                  <code className="code select-all">
                    ollama pull {status.ollama_model}
                  </code>
                </li>
                <li>Save this choice.</li>
              </ol>
            ),
          )}
        </fieldset>
        <div className="mt-5">
          <SubmitButton pending="Saving…">Save</SubmitButton>
        </div>
      </ActionForm>

      {status.openai_key === "app" && (
        <ActionForm
          action={async () => {
            const state = await forgetApiKey();
            if (state?.ok) setRemovedNotice(state.ok);
            return state;
          }}
          aria-label="Saved API key"
          className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-hairline pt-4"
        >
          <p className="text-sm text-ink-muted">Your OpenAI key is in this Mac&apos;s keychain.</p>
          <SubmitButton quiet danger pending="Removing…">
            Remove this key
          </SubmitButton>
        </ActionForm>
      )}
      {removedNotice && (
        <p role="status" className="mt-4 text-sm font-semibold">
          {removedNotice}
        </p>
      )}
    </>
  );
}
