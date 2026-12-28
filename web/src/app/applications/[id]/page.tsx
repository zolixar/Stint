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
      <Suspense fallback={<p className="text-graphite">Loading application…</p>}>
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
        <p className="text-lg">{a.role}</p>
        {a.applied_at && (
          <p className="mt-1 text-sm">
            Applied {relativeDays(a.applied_at, now)}
            {a.last_email_at && `, last email ${relativeDays(a.last_email_at, now)}`}
          </p>
        )}
      </PageHeader>

      <NextStepPanel application={a} resumes={resumes} latest={versions[0]} now={now} />

      {a.ghost.level !== "none" && (
        <p
          className={`mt-5 max-w-3xl border-l-2 pl-3 text-sm ${
            a.ghost.level === "likely" ? "border-red-pencil text-red-pencil" : "border-amber text-amber"
          }`}
        >
          {a.ghost.level === "likely"
            ? "They may not really be hiring for this: "
            : "This has been open for a while: "}
          {a.ghost.reasons.join(", ")}.
        </p>
      )}

      <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_19rem]">
        <Description application={a} now={now} />

        <aside className="space-y-10">
          <Aside id="versions" title="Your resume for this job">
            <Versions versions={versions} />
            {canTailor && versions.length > 0 && (
              <Link href={`/applications/${a.id}/tailor`} className="btn-quiet mt-3 no-underline">
                Tailor it again
              </Link>
            )}
          </Aside>

          {!CLOSED_STATUSES.has(a.status) && a.status !== "Saved" && (
            <Aside id="follow-up" title="Follow-up reminder">
              <FollowUpForm
                applicationId={a.id}
                // YYYY-MM-DD in local time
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
        <section aria-labelledby="repos-heading" className="mt-12 border-t border-rule pt-8">
          <h2 id="repos-heading" className="font-serif text-xl font-semibold">
            Your projects that fit this job
          </h2>
          <Suspense fallback={<p className="mt-2 text-sm text-graphite">Checking GitHub…</p>}>
            <GitHubMatches applicationId={a.id} />
          </Suspense>
        </section>
      )}

      <section aria-label="Change or delete" className="mt-16 space-y-6 border-t border-rule pt-6">
        <EditDetails application={a} />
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
          <p className="text-sm text-graphite">
            You can&apos;t delete this application: it&apos;s your record of the resume you made for it.
          </p>
        )}
      </section>
    </>
  );
}

function Aside({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-6">
      <h2 id={`${id}-heading`} className="mb-2.5 font-serif text-xl font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Description({ application: a, now }: { application: Application; now: Date }) {
  const saved = a.archived_jd_markdown;
  const form = (
    <ActionForm action={updateApplication} className="mt-3 space-y-3" aria-label="Job description">
      <input type="hidden" name="application_id" value={a.id} />
      <AreaField
        key={saved ?? ""} // starts from the saved text again, while the form can still say "Saved."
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
    <section id="description" aria-labelledby="jd-heading" className="scroll-mt-6">
      <h2 id="jd-heading" className="font-serif text-xl font-semibold">
        Job description
      </h2>
      {saved ? (
        <>
          {a.jd_first_seen_at && (
            <p className="mt-1 text-sm text-graphite">
              Your copy. First seen {formatDate(a.jd_first_seen_at, now)}.
            </p>
          )}
          <div className="mt-4">
            <JobText text={saved} />
          </div>
          <details className="mt-6">
            <summary className="cursor-pointer text-sm text-blue-pencil">Edit the description</summary>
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
  if (versions.length === 0) return <p className="text-sm text-graphite">You haven&apos;t made one yet.</p>;
  return (
    <ul className="divide-y divide-rule border-y border-rule">
      {versions.map((v) => (
        <li key={v.id} className="py-3">
          <Link href={`/versions/${v.id}`} className="font-medium text-ink">
            Version from {formatDate(v.created_at)}
          </Link>
          <p className="mt-0.5 text-sm text-graphite">{describeDiff(v.diff_stats)}.</p>
          {!v.pdf_sha256 ? (
            <p className="mt-0.5 text-sm text-amber">The PDF isn&apos;t built yet.</p>
          ) : (
            v.ats_passed === false && (
              <p className="mt-0.5 text-sm text-red-pencil">Software may misread this PDF.</p>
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
          <a href={link.toString()} target="_blank" rel="noreferrer" className="break-all text-blue-pencil">
            Open on {link.hostname.replace(/^www\./, "")}
          </a>
        </p>
      )}
      {latest && (
        <p className={latest.listing_state === "closed" ? "text-red-pencil" : "text-graphite"}>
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
              className="text-blue-pencil"
            >
              Read the saved copy
            </a>
          )}
        </p>
      )}
      <ActionForm action={snapshotListing} className="space-y-2" aria-label="Check the listing">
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
    <ul className="space-y-3 text-sm">
      {emails.map((e) => {
        const status = e.detected_status
          ? (STATUS_LABEL[e.detected_status as ApplicationStatus] ?? e.detected_status)
          : null;
        const quote = e.classification_reason?.split(": ").slice(1).join(": ");
        return (
          <li key={e.id}>
            <span className="text-graphite">{formatDate(e.received_at, now)}:</span> {e.subject}
            {status && (
              <span className="block text-xs text-graphite" title={e.match_reason ?? undefined}>
                Read as {status}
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
      <summary className="cursor-pointer text-sm text-blue-pencil">Edit the company, role or link</summary>
      <ActionForm
        action={updateApplication}
        className="mt-3 grid max-w-2xl gap-4 sm:grid-cols-2"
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
