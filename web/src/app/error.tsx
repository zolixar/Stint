"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { PageHeader } from "@/components/page-header";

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
  const [offline, setOffline] = useState(false);

  // A built app never tells the browser what went wrong on the server, so ask the engine itself.
  useEffect(() => {
    let current = true;
    fetch("/backend/system/health")
      .then((res) => res.ok)
      .catch(() => false)
      .then((up) => current && setOffline(!up));
    return () => {
      current = false;
    };
  }, [error]);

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
    <div className="max-w-prose">
      <PageHeader title={offline ? "Stint's engine isn't running" : "This page couldn't load"}>
        {offline
          ? "Quit Stint and open it again. Everything you saved is still on this Mac."
          : "Something unexpected happened. Everything you saved is still on this Mac."}
      </PageHeader>
      <button type="button" onClick={tryAgain} disabled={pending} className="btn mt-6">
        {pending ? "Trying…" : "Try again"}
      </button>
      {offline && (
        <details className="mt-10 text-sm text-graphite">
          <summary className="cursor-pointer">Running Stint from a terminal?</summary>
          <p className="mt-2">
            In <code className="font-mono">backend/</code>, run{" "}
            <code className="font-mono">.venv/bin/uvicorn app.main:app --no-access-log</code>
          </p>
        </details>
      )}
    </div>
  );
}
