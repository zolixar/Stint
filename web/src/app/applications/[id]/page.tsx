import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import {
  deleteApplication,
  setApplicationStatus,
  snapshotListing,
  updateApplication,
} from "@/app/actions";
import { AreaField, TextField } from "@/components/fields";
import {
  ActionForm,
  ConfirmDeleteForm,
  FollowUpForm,
  StatusSelect,
  SubmitButton,
} from "@/components/forms";
import { GitHubMatches } from "@/components/github-matches";
import { JobText } from "@/components/job-text";
import { NextStepPanel } from "@/components/next-step-panel";
import { PageHeader } from "@/components/page-header";
import { api, getApplication, unwrap } from "@/lib/api/client";
import {
  CLOSED_STATUSES,
  STATUS_LABEL,
  type Application,
  type ApplicationStatus,
  type EmailEvent,
  type Snapshot,
  type Version,
} from "@/lib/api/types";
import { describeDiff } from "@/lib/diff-text";
import { formatDate, relativeDays, safeHttpUrl } from "@/lib/format";
import { orNotFound, routeId, titleFrom } from "@/lib/page";

export function generateMetadata({ params }: PageProps<"/applications/[id]">): Promise<Metadata> {
  return titleFrom(params, getApplication, (a) => `${a.company}, ${a.role}`, "Application");
}

export default function ApplicationPage({ params }: PageProps<"/applications/[id]">) {
  return (
    <div className="max-w-5xl">
      <Suspense fallback={<p className="text-sm text-ink-muted">Loading application…</p>}>
        <ApplicationView params={params} />
      </Suspense>
    </div>
  );
}

async function ApplicationView({ params }: { params: Promise<{ id: string }> }) {
  const id = await routeId(params);
  const a = await orNotFound(getApplication(id));
  const [versions, resumes, snapshots, emails] = await Promise.all([
    unwrap(api.GET("/api/resumes/versions", { params: { query: { job_application_id: id } } })),
    unwrap(api.GET("/api/master-resumes")),
    unwrap(api.GET("/api/applications/{application_id}/snapshots", { params: { path: { application_id: id } } })),
    unwrap(api.GET("/api/applications/{application_id}/emails", { params: { path: { application_id: id } } })),
  ]);
  const now = new Date();
  const canTailor = Boolean(a.archived_jd_markdown) && resumes.length > 0;

  return (
    <>
      <PageHeader
        back={{ href: "/", label: "Applications" }}
        title={a.company}
        actions={
          <StatusSelect
            applicationId={a.id}
            value={a.status}
            action={setApplicationStatus}
            label={`Stage for ${a.company}`}
            heading="Stage"
          />
        }
      >
        <p className="font-display text-base font-medium text-ink">{a.role}</p>
        {a.applied_at && (
          <p className="mt-1 text-sm tabular text-ink-muted">
            Applied {relativeDays(a.applied_at, now)}
            {a.last_email_at && `, last email ${relativeDays(a.last_email_at, now)}`}
          </p>
        )}
      </PageHeader>

      <NextStepPanel application={a} resumes={resumes} latest={versions[0]} now={now} />

      {a.ghost.level !== "none" && (
        <div
          className={`card-glass mt-5 max-w-3xl px-5 py-3.5 text-sm ${
            a.ghost.level === "likely" ? "card-glass-danger text-red-pencil" : "card-glass-warn text-amber"
          }`}
        >
          <span className="font-display font-semibold">
            {a.ghost.level === "likely"
              ? "They may not really be hiring for this: "
              : "This has been open for a while: "}
          </span>
          {a.ghost.reasons.join(", ")}.
        </div>
      )}

      <div className="mt-8 grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <Description application={a} now={now} />

        <aside className="space-y-5">
          <Aside id="versions" title="Your resume for this job">
            <Versions versions={versions} />
            {canTailor && versions.length > 0 && (
              <Link href={`/applications/${a.id}/tailor`} className="btn-quiet mt-4 no-underline">
                Tailor it again
              </Link>
            )}
          </Aside>

          {!CLOSED_STATUSES.has(a.status) && a.status !== "Saved" && (
            <Aside id="follow-up" title="Follow-up reminder">
              <FollowUpForm
                applicationId={a.id}
                date={a.next_follow_up_at ? new Date(a.next_follow_up_at).toLocaleDateString("en-CA") : ""}
                action={updateApplication}
              />
            </Aside>
          )}

          <Aside id="listing" title="The listing">
            <Listing application={a} copies={snapshots} now={now} />
          </Aside>

          {emails.length > 0 && (
            <Aside id="emails" title="Email">
              <Emails emails={emails} now={now} />
            </Aside>
          )}
        </aside>
      </div>

      {a.archived_jd_markdown && resumes.length > 0 && (
        <section aria-labelledby="repos-heading" className="card-glass mt-6 p-6">
          <h2 id="repos-heading" className="heading-section">
            Your projects that fit this job
          </h2>
          <Suspense fallback={<p className="mt-2 text-sm text-ink-muted">Checking GitHub…</p>}>
            <GitHubMatches applicationId={a.id} />
          </Suspense>
        </section>
      )}

      <section aria-label="Change or delete" className="card-glass mt-6 space-y-6 p-6">
        <EditDetails application={a} />
        <div className="border-t border-hair-soft pt-5">
          {a.version_count === 0 ? (
            <ConfirmDeleteForm
              action={deleteApplication}
              hiddenName="application_id"
              hiddenValue={a.id}
              description="Deleting removes this application and its saved description. It can't be undone."
              label="Delete application"
              confirmLabel="Yes, delete it"
            />
          ) : (
            <p className="text-sm text-ink-muted">
              You can&apos;t delete this application: it&apos;s your record of the resume you made for it.
            </p>
          )}
        </div>
      </section>
    </>
  );
}

function Aside({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="card-glass scroll-mt-6 p-5">
      <h2 id={`${id}-heading`} className="heading-card mb-3">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Description({ application: a, now }: { application: Application; now: Date }) {
  const saved = a.archived_jd_markdown;
  const form = (
    <ActionForm action={updateApplication} className="mt-4 space-y-3" aria-label="Job description">
      <input type="hidden" name="application_id" value={a.id} />
      <AreaField
        key={saved ?? ""}
        label="The whole text of the listing"
        name="archived_jd_markdown"
        rows={12}
        defaultValue={saved ?? ""}
        required={!saved}
      />
      <SubmitButton quiet={Boolean(saved)} pending="Saving…">
        Save description
      </SubmitButton>
    </ActionForm>
  );
  return (
    <section id="description" aria-labelledby="jd-heading" className="card-glass scroll-mt-6 p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="jd-heading" className="heading-section">
          Job description
        </h2>
        {saved && a.jd_first_seen_at && (
          <span className="pill tabular">First seen {formatDate(a.jd_first_seen_at, now)}</span>
        )}
      </div>
      {saved ? (
        <>
          <div className="mt-4">
            <JobText text={saved} />
          </div>
          <details className="mt-6 border-t border-hair-soft pt-4">
            <summary className="cursor-pointer font-display text-sm font-semibold text-blue-pencil">
              Edit the description
            </summary>
            {form}
          </details>
        </>
      ) : (
        form
      )}
    </section>
  );
}

function Versions({ versions }: { versions: Version[] }) {
  if (versions.length === 0) return <p className="text-sm text-ink-muted">You haven&apos;t made one yet.</p>;
  return (
    <ul className="divide-y divide-hair-soft">
      {versions.map((v) => (
        <li key={v.id} className="py-3 first:pt-0 last:pb-0">
          <Link href={`/versions/${v.id}`} className="font-display text-sm font-semibold text-ink no-underline hover:underline">
            Version from {formatDate(v.created_at)}
          </Link>
          <p className="mt-0.5 text-xs text-ink-muted">{describeDiff(v.diff_stats)}.</p>
          {!v.pdf_sha256 ? (
            <p className="mt-1.5">
              <span className="pill pill-amber">PDF not built</span>
            </p>
          ) : (
            v.ats_passed === false && (
              <p className="mt-1.5">
                <span className="pill pill-red">ATS warnings</span>
              </p>
            )
          )}
        </li>
      ))}
    </ul>
  );
}

function Listing({ application: a, copies, now }: { application: Application; copies: Snapshot[]; now: Date }) {
  const link = safeHttpUrl(a.job_url);
  const latest = copies[0];
  const withText = copies.find((c) => c.has_text);
  return (
    <div className="space-y-3 text-sm">
      {link && (
        <p>
          <a href={link.toString()} target="_blank" rel="noreferrer" className="break-all font-medium text-blue-pencil hover:underline">
            Open on {link.hostname.replace(/^www\./, "")} ↗
          </a>
        </p>
      )}
      {latest && (
        <p className={latest.listing_state === "closed" ? "text-red-pencil" : "text-ink-muted"}>
          {latest.listing_state === "closed"
            ? `Closed when Stint last looked, ${relativeDays(latest.fetched_at, now)}: ${latest.closed_reason}.`
            : latest.listing_state === "open"
              ? `Still open when Stint last looked, ${relativeDays(latest.fetched_at, now)}.`
              : `Stint couldn't tell whether it's open, ${relativeDays(latest.fetched_at, now)}.`}{" "}
          {withText && (
            <a
              href={`/backend/applications/${a.id}/snapshots/${withText.id}/text`}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-blue-pencil hover:underline"
            >
              Read the saved copy
            </a>
          )}
        </p>
      )}
      <ActionForm action={snapshotListing} className="space-y-2.5" aria-label="Check the listing">
        <input type="hidden" name="application_id" value={a.id} />
        {!a.job_url && <TextField label="Link to the listing" name="url" type="url" required placeholder="https://" />}
        <SubmitButton quiet pending="Opening the page…">
          {latest ? "Check it again" : "Save a copy of the page"}
        </SubmitButton>
      </ActionForm>
    </div>
  );
}

function Emails({ emails, now }: { emails: EmailEvent[]; now: Date }) {
  return (
    <ul className="divide-y divide-hair-soft text-sm">
      {emails.map((e) => {
        const status = e.detected_status
          ? (STATUS_LABEL[e.detected_status as ApplicationStatus] ?? e.detected_status)
          : null;
        const quote = e.classification_reason?.split(": ").slice(1).join(": ");
        return (
          <li key={e.id} className="py-2.5 first:pt-0 last:pb-0">
            <span className="font-mono text-xs text-ink-faint tabular">{formatDate(e.received_at, now)}</span>
            <p className="mt-0.5 text-ink">{e.subject}</p>
            {status && (
              <span className="mt-1 block text-xs text-ink-muted" title={e.match_reason ?? undefined}>
                Read as <strong className="font-semibold text-ink">{status}</strong>
                {quote ? `, because it says ${quote}` : ""}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function EditDetails({ application: a }: { application: Application }) {
  return (
    <details>
      <summary className="cursor-pointer font-display text-sm font-semibold text-blue-pencil">
        Edit the company, role or link
      </summary>
      <ActionForm
        action={updateApplication}
        className="mt-4 grid max-w-2xl gap-4 sm:grid-cols-2"
        aria-label="Edit application"
      >
        <input type="hidden" name="application_id" value={a.id} />
        <TextField key={`company ${a.company}`} label="Company" name="company" defaultValue={a.company} required />
        <TextField key={`role ${a.role}`} label="Role" name="role" defaultValue={a.role} required />
        <TextField
          key={`link ${a.job_url}`}
          label="Link to the listing"
          name="job_url"
          type="url"
          defaultValue={a.job_url ?? ""}
          placeholder="https://"
          className="sm:col-span-2"
        />
        <div className="sm:col-span-2">
          <SubmitButton quiet pending="Saving…">
            Save
          </SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}
