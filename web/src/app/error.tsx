"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

export default function ErrorPage({
  error,
  reset,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  unstable_retry?: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const offline =
    error.name === "BackendUnreachableError" || /reach the Stint backend/i.test(error.message);

  const tryAgain = () => {
    if (unstable_retry) {
      unstable_retry();
      return;
    }
    start(() => {
      router.refresh();
      reset();
    });
  };

  return (
    <div className="mx-auto max-w-prose">
      <h1 className="font-serif text-2xl font-semibold">
        {offline ? "The Stint backend isn't running" : "This page couldn't load"}
      </h1>
      <p className="mt-3 text-graphite">
        {offline ? (
          <>
            Start it from the <code className="font-mono text-sm">backend/</code> folder with{" "}
            <code className="font-mono text-sm">.venv/bin/uvicorn app.main:app --reload --no-access-log</code>, then
            try again.
          </>
        ) : (
          <>
            {error.message || "The local backend may be stopped or returned an unexpected error."}{" "}
            Check that <code className="font-mono text-sm">uvicorn app.main:app --no-access-log</code> is running
            and try again.
          </>
        )}
      </p>
      <button type="button" onClick={tryAgain} disabled={pending} className="btn mt-6">
        {pending ? "Retrying…" : "Try again"}
      </button>
    </div>
  );
}
