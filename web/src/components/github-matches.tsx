import { connection } from "next/server";

import { refreshGitHubMatches } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { api, unwrap } from "@/lib/api/client";
import type { GitHubMatches as Matches } from "@/lib/api/types";
import { formatDate } from "@/lib/format";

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
      ? "Add a GitHub profile link to your master resume to match your public repositories."
      : raw;
    return <p className="mt-2 text-sm text-graphite">{friendly}</p>;
  }
  return (
    <>
      {data.matches.length === 0 ? (
        <p className="mt-2 text-sm text-graphite">
          None of {data.username}&apos;s public repositories touch this job&apos;s keywords.
        </p>
      ) : (
        <ol className="mt-3 space-y-4">
          {data.matches.map((m) => (
            <li key={m.url}>
              <a href={m.url} target="_blank" rel="noreferrer" className="font-medium text-blue-pencil">
                {m.name}
              </a>
              {m.description && <p className="text-sm">{m.description}</p>}
              <p className="mt-0.5 text-sm text-graphite">{m.reasons.join("; ")}</p>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-graphite">
        <span>
          From github.com/{data.username}, checked {formatDate(data.fetched_at)}
          {data.cached ? " (cached)" : ""}.
        </span>
        <ActionForm action={refreshGitHubMatches} className="inline-flex items-center gap-2">
          <input type="hidden" name="application_id" value={applicationId} />
          <SubmitButton quiet pending="Refreshing…">
            Refresh
          </SubmitButton>
        </ActionForm>
      </div>
    </>
  );
}
