"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";

import { connectEmail, scanLibrary, syncEmail } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";

/** Opens the provider's sign-in page in a new tab and refreshes this one when you return. */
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
  const id = useId();
  return (
    <ActionForm action={syncEmail} aria-label="Check mail">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor={id}>
            Look back
          </label>
          <select id={id} name="days" defaultValue="30" className="field w-auto">
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
          </select>
        </div>
        <SubmitButton pending="Reading mail…">Check now</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ScanForm() {
  return (
    <ActionForm action={() => scanLibrary()} aria-label="Look for new PDFs">
      <SubmitButton quiet pending="Looking…">
        Look for new PDFs
      </SubmitButton>
    </ActionForm>
  );
}
