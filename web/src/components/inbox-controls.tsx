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
          <a href={authUrl} target="_blank" rel="noreferrer" className="link text-sm">
            Open sign-in page
          </a>
        )}
      </div>
      {error && (
        <p role="alert" className="field-error">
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
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={id}>
          How far to look back
        </label>
        <select id={id} name="days" defaultValue="30" className="capsule">
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </select>
        <SubmitButton quiet pending="Reading mail…">
          Check now
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ScanForm() {
  return (
    <ActionForm action={() => scanLibrary()} aria-label="Look for new PDFs">
      <SubmitButton quiet pending="Scanning…">
        Scan now
      </SubmitButton>
    </ActionForm>
  );
}
