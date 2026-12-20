"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition, type FormEvent } from "react";

import { connectEmail, scanLibrary, syncEmail, type SyncState } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";

/** Opens the provider's sign-in page in a new tab and refreshes Inbox when you return. */
export function ConnectButton({ provider, label }: { provider: "gmail" | "outlook"; label: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!authUrl) return;
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [authUrl, router]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const res = await connectEmail(provider);
              if (res.url) {
                setAuthUrl(res.url);
                window.open(res.url, "_blank", "noopener");
              } else {
                setError(res.error ?? "Couldn't start sign-in.");
              }
            })
          }
        >
          {pending ? "Opening sign-in…" : label}
        </button>
        {authUrl && (
          <a href={authUrl} target="_blank" rel="noreferrer" className="text-sm text-blue-pencil">
            Open sign-in page
          </a>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-pencil">
          {error}
        </p>
      )}
    </div>
  );
}

export function SyncForm() {
  const [days, setDays] = useState("30");
  const [state, action, actionPending] = useActionState<SyncState, FormData>(syncEmail, null);
  const [transitionPending, startTransition] = useTransition();
  const pending = actionPending || transitionPending;

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };

  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-wrap items-end gap-3" aria-label="Sync mail">
      <div>
        <label className="label" htmlFor="days">
          Look back
        </label>
        <select
          id="days"
          name="days"
          value={days}
          onChange={(e) => setDays(e.target.value)}
          className="field w-auto"
        >
          <option value="7">7 days</option>
          <option value="30">30 days</option>
          <option value="90">90 days</option>
        </select>
      </div>
      <button type="submit" className="btn" disabled={pending} aria-busy={pending}>
        {pending ? "Reading mail…" : "Sync now"}
      </button>
      {state?.summary && (
        <p role="status" className="w-full text-sm">
          {state.summary}
        </p>
      )}
      {state?.error && (
        <p role="alert" className="w-full text-sm text-red-pencil">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function ScanForm() {
  return (
    <ActionForm action={() => scanLibrary()} aria-label="Scan folders">
      <SubmitButton quiet pending="Scanning…">
        Scan folders now
      </SubmitButton>
    </ActionForm>
  );
}
