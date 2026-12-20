import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import {
  createVersion,
  deleteApplication,
  setApplicationStatus,
  snapshotListing,
  updateApplication,
} from "@/app/actions";
import {
  ActionForm,
  ConfirmDeleteForm,
  FollowUpForm,
  StatusSelect,
  SubmitButton,
} from "@/components/forms";
import { GitHubMatches } from "@/components/github-matches";
import { ApiError, api, unwrap } from "@/lib/api/client";
import {
  CLOSED_STATUSES,
  STATUS_LABEL,
  type Application,
  type ApplicationStatus,
} from "@/lib/api/types";
import { describeDiff } from "@/lib/diff-text";
import { dayDelta, formatDate, parsePositiveInt, relativeDays, safeHttpUrl } from "@/lib/format";

export async function generateMetadata({
  params,
}: PageProps<"/applications/[id]">): Promise<Metadata> {
  const id = parsePositiveInt((await params).id);
  if (id === null) return { title: "Application" };
  try {
    const app = await unwrap(
      api.GET("/api/applications/{application_id}", { params: { path: { application_id: id } } }),
    );
    return { title: `${app.company} — ${app.role}` };
  } catch {
    return { title: "Application" };
  }
}

export default function ApplicationPage({ params }: PageProps<"/applications/[id]">) {
  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm">
        <Link href="/" className="text-graphite">
          Pipeline
        </Link>
      </p>
      <Suspense fallback={<p className="mt-6 text-graphite">Loading application…</p>}>
        <ApplicationView params={params} />
      </Suspense>
    </div>
  );
}

async function ApplicationView({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const id = parsePositiveInt((await params).id);
  if (id === null) notFound();

  let application: Application;
  try {
    application = await unwrap(
      api.GET("/api/applications/{application_id}", { params: { path: { application_id: id } } }),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const [versions, masters, snapshots, emails] = await Promise.all([
    unwrap(api.GET("/api/resumes/versions", { params: { query: { job_application_id: id } } })),
    unwrap(api.GET("/api/master-resumes")),
    unwrap(api.GET("/api/applications/{application_id}/snapshots", { params: { path: { application_id: id } } })),
    unwrap(api.GET("/api/applications/{application_id}/emails", { params: { path: { application_id: id } } })),
  ]);
  const now = new Date();
  const a = application;
  const closed = CLOSED_STATUSES.has(a.status);
  const followUpDue = !closed && a.next_follow_up_at ? dayDelta(a.next_follow_up_at, now) : null;
  const followUpValue = a.next_follow_up_at
    ? new Date(a.next_follow_up_at).toLocaleDateString("en-CA") // YYYY-MM-DD in local time
    : "";
  const listingUrl = safeHttpUrl(a.job_url);

  return (
    <>
      <header className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl font-semibold tracking-tight">{a.company}</h1>
          <p className="mt-1 text-lg text-graphite">{a.role}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {a.archived_jd_markdown && masters.length > 0 && (
            <Link href={`/applications/${a.id}/tailor`} className="btn-quiet no-underline">
              Tailor a version
            </Link>
          )}
          <Link
            href={`/applications/${a.id}/brief`}
            className={`${a.status === "Interview" ? "btn" : "btn-quiet"} no-underline`}
          >
            Interview brief
          </Link>
          <StatusSelect
            applicationId={a.id}
            value={a.status}
            action={setApplicationStatus}
            label={`Stage for ${a.company}`}
          />
        </div>
      </header>

      {a.ghost.level !== "none" && (
        <p
          className={`mt-4 max-w-3xl border-l-2 pl-3 text-sm ${
            a.ghost.level === "likely" ? "border-red-pencil text-red-pencil" : "border-amber text-amber"
          }`}
        >
          {a.ghost.level === "likely" ? "This may be a ghost listing: " : "Worth watching: "}
          {a.ghost.reasons.join("; ")}.
        </p>
      )}

      <dl className="mt-8 grid grid-cols-2 gap-x-8 gap-y-4 border-y border-rule py-5 text-sm sm:grid-cols-4">
        <Fact term="Applied">
          {a.applied_at ? `${formatDate(a.applied_at, now)}, ${relativeDays(a.applied_at, now)}` : "Not yet"}
        </Fact>
        <Fact term="Last email">
          {a.last_email_at ? relativeDays(a.last_email_at, now) : "None synced"}
        </Fact>
        <Fact term="Listing">
          {listingUrl ? (
            <a href={listingUrl.toString()} target="_blank" rel="noreferrer" className="break-all text-blue-pencil">
              {listingUrl.hostname}
            </a>
          ) : a.job_url ? (
            <span className="break-all text-graphite">{a.job_url}</span>
          ) : (
            "No link"
          )}
        </Fact>
        <Fact term="First seen">
          {a.jd_first_seen_at ? relativeDays(a.jd_first_seen_at, now) : "Unknown"}
          {a.repost_count > 0 && `, reposted ${a.repost_count}×`}
          {a.listing_state === "closed" && <span className="block text-red-pencil">Listing closed</span>}
        </Fact>
      </dl>

      <div className="flex flex-wrap items-start justify-between gap-6">
        <FollowUpForm
          applicationId={a.id}
          initialDate={followUpValue}
          overdueDays={followUpDue !== null && followUpDue < 0 ? -followUpDue : null}
          action={updateApplication}
        />

        <details className="mt-5">
          <summary className="cursor-pointer text-sm text-blue-pencil">Edit company, role or URL</summary>
          <ActionForm
            key={`${a.company}|${a.role}|${a.job_url ?? ""}`}
            action={updateApplication}
            className="mt-3 grid gap-3 sm:grid-cols-2"
            aria-label="Edit application details"
          >
            <input type="hidden" name="application_id" value={a.id} />
            <div>
              <label className="label" htmlFor="edit-company">
                Company
              </label>
              <input id="edit-company" name="company" defaultValue={a.company} required className="field" />
            </div>
            <div>
              <label className="label" htmlFor="edit-role">
                Role
              </label>
              <input id="edit-role" name="role" defaultValue={a.role} required className="field" />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="edit-job-url">
                Listing URL
              </label>
              <input
                id="edit-job-url"
                name="job_url"
                type="url"
                defaultValue={a.job_url ?? ""}
                placeholder="https://..."
                className="field"
              />
            </div>
            <div className="sm:col-span-2">
              <SubmitButton quiet pending="Saving…">
                Save details
              </SubmitButton>
            </div>
          </ActionForm>
        </details>
      </div>

      <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_20rem]">
        <section aria-labelledby="jd-heading">
          <h2 id="jd-heading" className="font-serif text-xl font-semibold">
            Job description
          </h2>
          {a.archived_jd_markdown ? (
            <>
              <p className="mt-1 text-sm text-graphite">
                Saved copy{a.jd_first_seen_at && ` from ${formatDate(a.jd_first_seen_at, now)}`}.
              </p>
              <div className="mt-4 max-w-prose text-[0.95rem] leading-relaxed whitespace-pre-wrap">
                {a.archived_jd_markdown}
              </div>
            </>
          ) : (
            <p className="mt-2 text-graphite">
              No job description saved yet. Paste it below so it&apos;s still here if the listing
              disappears, and so tailoring and ATS checks can measure keyword coverage.
            </p>
          )}
          <details className="mt-6" open={!a.archived_jd_markdown}>
            <summary className="cursor-pointer text-sm text-blue-pencil">
              {a.archived_jd_markdown ? "Edit saved description" : "Paste job description"}
            </summary>
            <ActionForm
              key={a.archived_jd_markdown ?? ""}
              action={updateApplication}
              className="mt-3 space-y-3"
              aria-label="Job description"
            >
              <input type="hidden" name="application_id" value={a.id} />
              <label className="sr-only" htmlFor="archived_jd_markdown">
                Job description
              </label>
              <textarea
                id="archived_jd_markdown"
                name="archived_jd_markdown"
                rows={12}
                defaultValue={a.archived_jd_markdown ?? ""}
                className="field font-mono text-sm"
              />
              <SubmitButton pending="Saving…">Save description</SubmitButton>
            </ActionForm>
          </details>
        </section>

        <aside>
          <section aria-labelledby="versions-heading">
            <h2 id="versions-heading" className="font-serif text-xl font-semibold">
              Resume versions
            </h2>
            {versions.length > 0 ? (
              <ul className="mt-3 divide-y divide-rule border-y border-rule">
                {versions.map((v) => (
                  <li key={v.id} className="py-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <Link href={`/versions/${v.id}`} className="font-medium text-ink">
                        Version {v.id}
                      </Link>
                      <span className="text-xs text-graphite">
                        {v.ats_passed === true
                          ? "ATS passed"
                          : v.ats_passed === false
                            ? "ATS problems"
                            : v.pdf_sha256
                              ? "Compiled"
                              : "Draft"}
                      </span>
                    </div>
                    <p className="mt-0.5 text-sm text-graphite">{describeDiff(v.diff_stats)}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-graphite">No resume linked to this application yet.</p>
            )}

            {masters.length > 0 ? (
              <ActionForm action={createVersion} className="mt-5 space-y-3" aria-label="New version">
                <input type="hidden" name="job_application_id" value={a.id} />
                {masters.length === 1 ? (
                  <input type="hidden" name="master_id" value={masters[0].id} />
                ) : (
                  <div>
                    <label className="label" htmlFor="master_id">
                      From master
                    </label>
                    <select id="master_id" name="master_id" className="field">
                      {masters.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <SubmitButton quiet pending="Creating…">
                  Snapshot master as-is
                </SubmitButton>
              </ActionForm>
            ) : (
              <p className="mt-4 text-sm text-graphite">
                <Link href="/resumes" className="text-blue-pencil">
                  Add a master resume
                </Link>{" "}
                to snapshot or tailor a version.
              </p>
            )}
          </section>

          <section aria-labelledby="snapshots-heading" className="mt-10">
            <h2 id="snapshots-heading" className="font-serif text-xl font-semibold">
              Listing snapshots
            </h2>
            <p className="mt-1 text-sm text-graphite">
              Archives the page as it looks now and checks whether it has closed.
            </p>
            {snapshots.length > 0 && (
              <ul className="mt-3 space-y-2.5 text-sm">
                {snapshots.map((s) => (
                  <li key={s.id}>
                    <span className="text-graphite">{formatDate(s.fetched_at, now)}:</span>{" "}
                    <span className={s.listing_state === "closed" ? "text-red-pencil" : undefined}>
                      {s.listing_state === "open"
                        ? "open"
                        : s.listing_state === "closed"
                          ? `closed (${s.closed_reason ?? `HTTP ${s.http_status}`})`
                          : `unclear${s.closed_reason ? ` (${s.closed_reason})` : ""}`}
                    </span>
                    <span className="ml-2 space-x-2 text-xs">
                      {s.has_text && (
                        <a
                          href={`/backend/applications/${a.id}/snapshots/${s.id}/text`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-pencil"
                        >
                          text
                        </a>
                      )}
                      {s.http_status < 400 && (
                        <a
                          href={`/backend/applications/${a.id}/snapshots/${s.id}/html`}
                          className="text-graphite"
                        >
                          raw HTML
                        </a>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <ActionForm action={snapshotListing} className="mt-4 space-y-2" aria-label="Snapshot listing">
              <input type="hidden" name="application_id" value={a.id} />
              {!a.job_url && (
                <div>
                  <label className="label" htmlFor="snapshot_url">
                    Listing URL
                  </label>
                  <input id="snapshot_url" name="url" type="url" required placeholder="https://..." className="field" />
                </div>
              )}
              <SubmitButton quiet pending="Fetching…">
                {snapshots.length ? "Check listing again" : "Snapshot listing now"}
              </SubmitButton>
            </ActionForm>
          </section>

          <section aria-labelledby="emails-heading" className="mt-10">
            <h2 id="emails-heading" className="font-serif text-xl font-semibold">
              Email
            </h2>
            {emails.length ? (
              <ul className="mt-3 space-y-3 text-sm">
                {emails.map((e) => {
                  const statusLabel = e.detected_status
                    ? (STATUS_LABEL[e.detected_status as ApplicationStatus] ?? e.detected_status)
                    : null;
                  const reasonPhrase = e.classification_reason?.includes(": ")
                    ? e.classification_reason.split(": ").slice(1).join(": ")
                    : e.classification_reason;
                  return (
                    <li key={e.id}>
                      <span className="text-graphite">{formatDate(e.received_at, now)}:</span> {e.subject}
                      {statusLabel && (
                        <span className="block text-xs text-graphite" title={e.match_reason ?? undefined}>
                          Read as {statusLabel}
                          {reasonPhrase ? `, because it says ${reasonPhrase}` : ""}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-graphite">
                Nothing synced yet. Connect a mailbox in{" "}
                <Link href="/inbox" className="text-blue-pencil">
                  Inbox
                </Link>{" "}
                and stages update on their own.
              </p>
            )}
          </section>
        </aside>
      </div>

      {a.archived_jd_markdown && (
        <section aria-labelledby="repos-heading" className="mt-12 border-t border-rule pt-8">
          <h2 id="repos-heading" className="font-serif text-xl font-semibold">
            Your projects that fit this job
          </h2>
          <Suspense fallback={<p className="mt-2 text-sm text-graphite">Checking GitHub…</p>}>
            <GitHubMatches applicationId={a.id} />
          </Suspense>
        </section>
      )}

      <section aria-label="Delete application" className="mt-16 border-t border-rule pt-6">
        {a.version_count === 0 ? (
          <ConfirmDeleteForm
            action={deleteApplication}
            hiddenName="application_id"
            hiddenValue={a.id}
            description="Deleting removes this application and its saved description. It can't be undone."
            label="Delete application"
            confirmLabel="Yes, delete permanently"
          />
        ) : (
          <p className="text-sm text-graphite">
            This application can&apos;t be deleted because it keeps a record of the resume you sent.
          </p>
        )}
      </section>
    </>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-graphite">{term}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}
