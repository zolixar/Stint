import { connection } from "next/server";

import { refreshGitHubMatches } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { api, unwrap } from "@/lib/api/client";
import type { GitHubMatches as Matches } from "@/lib/api/types";
import { formatDate, safeHttpUrl } from "@/lib/format";

/** Your public repositories that best back up this job's requirements. Read-only. */
export async function GitHubMatches({ applicationId }: { applicationId: number }) {
  await connection();
  let data: Matches;
  try {
    data = await unwrap(
      api.GET("/api/applications/{application_id}/github-matches", {
        params: { path: { application_id: applicationId }, query: {} },
      }),
    );
  } catch (err) {
    const raw = err instanceof Error ? err.message : "GitHub couldn't be checked.";
    const friendly = raw.includes("No GitHub username")
      ? "Add a link to your GitHub profile to your resume, and Stint finds your public projects that fit."
      : raw;
    return <p className="mt-2 text-sm text-ink-muted">{friendly}</p>;
  }
  return (
    <>
      {data.matches.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">
          None of {data.username}&apos;s public projects use what this job asks for.
        </p>
      ) : (
        <ol className="mt-4 divide-y divide-hair-soft">
          {data.matches.map((m) => {
            const href = safeHttpUrl(m.url)?.href;
            return (
              <li key={m.url} className="py-3 first:pt-0 last:pb-0">
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="font-display text-sm font-semibold text-blue-pencil no-underline hover:underline"
                  >
                    {m.name} ↗
                  </a>
                ) : (
                  <span className="font-display text-sm font-semibold text-ink">{m.name}</span>
                )}
                {m.description && <p className="mt-0.5 text-sm text-ink">{m.description}</p>}
                <p className="mt-1 text-xs text-ink-muted">{m.reasons.join("; ")}</p>
              </li>
            );
          })}
        </ol>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hair-soft pt-3 text-xs text-ink-faint">
        <span className="tabular">
          From github.com/{data.username}, checked {formatDate(data.fetched_at)}.
        </span>
        <ActionForm action={refreshGitHubMatches} className="inline-flex items-center gap-2">
          <input type="hidden" name="application_id" value={applicationId} />
          <SubmitButton quiet pending="Checking…">
            Check again
          </SubmitButton>
        </ActionForm>
      </div>
    </>
  );
}
