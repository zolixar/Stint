"use client";

import { useEffect, useState, useTransition } from "react";

import { PageHeader } from "@/components/page-header";

export default function ErrorPage({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  /** Asks the server for the page again, then shows it. */
  retry: () => void;
}) {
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

  return (
    <div className="card-glass card-glass-danger max-w-xl p-7">
      <PageHeader title={offline ? "Stint's engine isn't running" : "This page couldn't load"}>
        {offline
          ? "Quit Stint and open it again. Everything you saved is still on this Mac."
          : "Something unexpected happened. Everything you saved is still on this Mac."}
      </PageHeader>
      <button type="button" onClick={() => start(retry)} disabled={pending} className="btn mt-6">
        {pending ? "Trying…" : "Try again"}
      </button>
      {offline && (
        <details className="mt-6 border-t border-hair-soft pt-4 text-sm text-ink-muted">
          <summary className="cursor-pointer font-display font-semibold text-ink">
            Running Stint from a terminal?
          </summary>
          <p className="mt-2">
            In <code className="rounded-[6px] bg-well px-1.5 py-0.5 font-mono text-xs text-ink">backend/</code>, run{" "}
            <code className="rounded-[6px] bg-well px-1.5 py-0.5 font-mono text-xs text-ink">
              .venv/bin/uvicorn app.main:app --no-access-log
            </code>
          </p>
        </details>
      )}
    </div>
  );
}
