"use client";

import { useState, type ReactNode } from "react";

import { chooseTailoring, forgetApiKey } from "@/app/actions";
import { TextField } from "@/components/fields";
import { ActionForm, SubmitButton } from "@/components/forms";
import type { TailoringStatus } from "@/lib/api/types";
import { suggester } from "@/lib/tailoring";

type Provider = TailoringStatus["provider"];

/** Who suggests wording: nobody, OpenAI with your own key, or a model on this Mac. */
export function TailoringSettings({ status }: { status: TailoringStatus }) {
  const [choice, setChoice] = useState<Provider>(suggester(status));
  const [replacing, setReplacing] = useState(false);
  const askKey = status.openai_key === null || replacing;

  const option = (value: Provider, title: string, text: ReactNode, more?: ReactNode) => (
    <div className="border-b border-rule py-4">
      <label className="flex cursor-pointer gap-3">
        <input
          type="radio"
          name="provider"
          value={value}
          checked={choice === value}
          onChange={() => setChoice(value)}
          className="mt-1 size-4 shrink-0 accent-ink"
        />
        <span>
          <span className="font-semibold">{title}</span>
          <span className="mt-0.5 block max-w-prose text-graphite">{text}</span>
        </span>
      </label>
      {choice === value && more && <div className="mt-3 max-w-lg pl-7">{more}</div>}
    </div>
  );

  return (
    <>
      <ActionForm
        action={async (prev, form) => {
          const state = await chooseTailoring(prev, form);
          if (state?.ok) setReplacing(false);
          return state;
        }}
        aria-label="Wording suggestions"
        className="mt-4"
      >
        <fieldset className="border-t border-rule">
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
              {status.openai_host ?? "the API"}. Your name and contact details don&apos;t. OpenAI bills you for
              what you use.
            </>,
            askKey ? (
              <TextField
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
                          className="text-blue-pencil"
                        >
                          platform.openai.com
                        </a>
                        .{" "}
                      </>
                    )}
                    Stint keeps it in this Mac&apos;s keychain and uses {status.openai_model}.
                  </>
                }
              />
            ) : (
              <>
                <p className="text-graphite">
                  {status.openai_key === "app"
                    ? "Your key is saved in this Mac's keychain."
                    : "Using the key from Stint's .env file."}{" "}
                  Model: {status.openai_model}.
                </p>
                <button type="button" className="btn-quiet mt-2" onClick={() => setReplacing(true)}>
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
              <p className="text-graphite">Ollama is running with {status.ollama_model}.</p>
            ) : (
              <ol className="list-decimal space-y-1.5 pl-5 text-graphite">
                <li>
                  Install Ollama from{" "}
                  <a href="https://ollama.com/download" target="_blank" rel="noreferrer" className="text-blue-pencil">
                    ollama.com
                  </a>{" "}
                  and open it.
                </li>
                <li>
                  In the Terminal app, run{" "}
                  <code className="font-mono text-sm text-ink select-all">ollama pull {status.ollama_model}</code>
                </li>
                <li>Save this choice.</li>
              </ol>
            ),
          )}
        </fieldset>
        <div className="mt-4">
          <SubmitButton pending="Saving…">Save</SubmitButton>
        </div>
      </ActionForm>
      {/* A form of its own, so that Enter in the one above can only ever save. */}
      {status.openai_key === "app" && (
        <ActionForm
          action={() => forgetApiKey()}
          aria-label="Saved API key"
          className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-rule pt-4"
        >
          <p className="text-sm text-graphite">Your OpenAI key is in this Mac&apos;s keychain.</p>
          <SubmitButton quiet pending="Removing…">
            Remove this key
          </SubmitButton>
        </ActionForm>
      )}
    </>
  );
}
