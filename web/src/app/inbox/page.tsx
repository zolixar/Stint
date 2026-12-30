import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { assignEmail, disconnectEmail } from "@/app/actions";
import { ActionForm, ApplicationSelect, SubmitButton } from "@/components/forms";
import { ConnectButton, SyncForm } from "@/components/inbox-controls";
import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api/client";
import { STATUS_LABEL, type ApplicationStatus, type EmailAccount } from "@/lib/api/types";
import { formatDate, formatTime } from "@/lib/format";

export const metadata: Metadata = { title: "Email" };

const NAMES = { gmail: "Gmail", outlook: "Outlook" } as const;

function statusName(raw: string | null): string {
  if (!raw) return "Unknown";
  return STATUS_LABEL[raw as ApplicationStatus] ?? raw;
}

export default function InboxPage() {
  return (
    <div className="max-w-4xl">
      <PageHeader title="Email">
        Connect your mailbox and Stint moves each application along when a confirmation, interview,
        rejection or offer arrives. It can only read, and it keeps just the sender, subject and date of
        those emails. You can also skip this and set the stages yourself.
      </PageHeader>
      <Suspense fallback={<p className="mt-8 text-sm text-ink-muted">Loading accounts…</p>}>
        <InboxView />
      </Suspense>
    </div>
  );
}

async function InboxView() {
  await connection();
  const [accounts, unmatched, recent, applications] = await Promise.all([
    unwrap(api.GET("/api/email/accounts")),
    unwrap(api.GET("/api/email/events", { params: { query: { unmatched: true } } })),
    unwrap(api.GET("/api/email/events", { params: { query: { limit: 25 } } })),
    unwrap(api.GET("/api/applications")),
  ]);
  const connected = accounts.some((a) => a.connected);
  const companyOf = new Map(applications.map((a) => [a.id, a.company]));
  const options = applications.map(({ id, company, role }) => ({ id, company, role }));

  return (
    <div className="mt-8 space-y-6">
      <section aria-labelledby="accounts" className="card-glass p-6">
        <h2 id="accounts" className="heading-section">
          Mailboxes
        </h2>
        <ul className="mt-4 divide-y divide-hair-soft">
          {accounts.map((a) => (
            <Account key={a.provider} account={a} />
          ))}
        </ul>
      </section>

      {connected && (
        <section aria-labelledby="sync" className="card-glass p-6">
          <h2 id="sync" className="heading-section">
            Check for new mail
          </h2>
          <p className="mt-1 mb-4 text-sm text-ink-muted">
            Stint also does this by itself every 30 minutes while it&apos;s open.
          </p>
          <SyncForm />
        </section>
      )}

      {unmatched.length > 0 && (
        <section aria-labelledby="unmatched" className="card-glass card-glass-warn p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 id="unmatched" className="heading-section">
              Emails to place
            </h2>
            <span className="pill pill-amber tabular">{unmatched.length}</span>
          </div>
          <p className="mt-1 text-sm text-ink-muted">
            These look like they&apos;re about a job, but Stint can&apos;t tell which. Pick the application
            and its stage follows the email.
          </p>
          <ul className="mt-4 divide-y divide-hair-soft">
            {unmatched.map((e) => (
              <li key={e.id} className="py-4 first:pt-0 last:pb-0">
                <p className="font-display font-semibold text-ink">{e.subject}</p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  {e.sender}, <span className="tabular">{formatDate(e.received_at)}</span> · Reads as{" "}
                  <strong className="font-semibold text-ink">{statusName(e.detected_status)}</strong>
                </p>
                {applications.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-muted">
                    <Link href="/applications/new" className="font-medium text-blue-pencil hover:underline">
                      Add the job
                    </Link>{" "}
                    first, then link this email to it.
                  </p>
                ) : (
                  <ActionForm action={assignEmail} className="mt-3 flex flex-wrap items-center gap-2">
                    <input type="hidden" name="event_id" value={e.id} />
                    <ApplicationSelect
                      label={`Application for "${e.subject}"`}
                      value={null}
                      applications={options}
                      required
                    />
                    <SubmitButton quiet pending="Saving…">
                      Link email
                    </SubmitButton>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="recent" className="card-glass p-6">
          <h2 id="recent" className="heading-section">
            Recent emails about jobs
          </h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-hair text-xs uppercase tracking-[0.06em] text-ink-faint">
                  <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Received</th>
                  <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Subject</th>
                  <th scope="col" className="py-2.5 pr-4 font-display font-semibold">Read as</th>
                  <th scope="col" className="py-2.5 font-display font-semibold">Application</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair-soft">
                {recent.map((e) => (
                  <tr key={e.id} className="align-top">
                    <td className="py-3 pr-4 whitespace-nowrap tabular text-ink-muted">{formatDate(e.received_at)}</td>
                    <td className="py-3 pr-4 text-ink" title={e.classification_reason ?? undefined}>
                      {e.subject}
                    </td>
                    <td className="py-3 pr-4">
                      <span className="pill">{statusName(e.detected_status)}</span>
                    </td>
                    <td className="py-3">
                      {e.job_application_id ? (
                        <Link
                          href={`/applications/${e.job_application_id}`}
                          className="font-medium text-blue-pencil hover:underline"
                        >
                          {companyOf.get(e.job_application_id) ?? `#${e.job_application_id}`}
                        </Link>
                      ) : (
                        <span className="pill pill-amber">Not placed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function Account({ account: a }: { account: EmailAccount }) {
  const name = NAMES[a.provider];
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
      <div className="max-w-prose">
        <div className="flex items-center gap-2.5">
          <p className="font-display font-semibold text-ink">{name}</p>
          {a.connected && <span className="pill pill-green">Connected</span>}
        </div>
        {a.error ? (
          <p className="mt-1 text-sm text-red-pencil">{a.error}</p>
        ) : a.connected ? (
          <p className="mt-1 text-sm text-ink-muted">
            Reading <strong className="font-medium text-ink">{a.account}</strong>
            {a.last_sync_at ? `, last checked ${formatTime(a.last_sync_at)}` : ", not checked yet"}.
          </p>
        ) : a.configured ? (
          <p className="mt-1 text-sm text-ink-muted">Ready to connect. You&apos;ll sign in with {name} directly.</p>
        ) : (
          <details className="mt-1 text-sm text-ink-muted">
            <summary className="cursor-pointer font-medium text-blue-pencil">
              Needs a setup of about 15 minutes, once
            </summary>
            <p className="mt-2">
              {name} only lets apps read mail that are registered with them, so you register your own copy of
              Stint. {a.setup_hint}
            </p>
            <p className="mt-2">
              {a.provider === "gmail" ? "Both go" : "It goes"} in the file{" "}
              <code className="rounded-[6px] bg-well px-1.5 py-0.5 font-mono text-xs text-ink">backend/.env</code> in
              Stint&apos;s folder. Then quit Stint and open it again.
            </p>
          </details>
        )}
      </div>
      {a.connected ? (
        <ActionForm action={disconnectEmail}>
          <input type="hidden" name="provider" value={a.provider} />
          <SubmitButton quiet pending="Disconnecting…">
            Disconnect
          </SubmitButton>
        </ActionForm>
      ) : (
        a.configured && !a.error && <ConnectButton provider={a.provider} label={`Connect ${name}`} />
      )}
    </li>
  );
}
