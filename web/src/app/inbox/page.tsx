import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { assignEmail, disconnectEmail } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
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
      <Suspense fallback={<p className="mt-8 text-graphite">Loading accounts…</p>}>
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

  return (
    <>
      <section aria-labelledby="accounts" className="mt-10">
        <h2 id="accounts" className="font-serif text-xl font-semibold">
          Mailboxes
        </h2>
        <ul className="mt-3 divide-y divide-rule border-y border-rule">
          {accounts.map((a) => (
            <Account key={a.provider} account={a} />
          ))}
        </ul>
      </section>

      {connected && (
        <section aria-labelledby="sync" className="mt-10">
          <h2 id="sync" className="font-serif text-xl font-semibold">
            Check for new mail
          </h2>
          <p className="mt-1 mb-4 text-sm text-graphite">
            Stint also does this by itself every 30 minutes while it&apos;s open.
          </p>
          <SyncForm />
        </section>
      )}

      {unmatched.length > 0 && (
        <section aria-labelledby="unmatched" className="mt-10">
          <h2 id="unmatched" className="font-serif text-xl font-semibold">
            Emails to place
          </h2>
          <p className="mt-1 text-sm text-graphite">
            These look like they&apos;re about a job, but Stint can&apos;t tell which. Pick the application
            and its stage follows the email.
          </p>
          <ul className="mt-4 space-y-4">
            {unmatched.map((e) => (
              <li key={e.id} className="border-l-2 border-amber pl-4">
                <p className="font-medium">{e.subject}</p>
                <p className="text-sm text-graphite">
                  {e.sender}, {formatDate(e.received_at)}. Reads as {statusName(e.detected_status)}.
                </p>
                {applications.length === 0 ? (
                  <p className="mt-2 text-sm text-graphite">
                    <Link href="/applications/new" className="text-blue-pencil">
                      Add the job
                    </Link>{" "}
                    first, then link this email to it.
                  </p>
                ) : (
                  <ActionForm action={assignEmail} className="mt-2 flex flex-wrap items-center gap-2">
                    <input type="hidden" name="event_id" value={e.id} />
                    <label className="sr-only" htmlFor={`assign-${e.id}`}>
                      Application
                    </label>
                    <select
                      id={`assign-${e.id}`}
                      name="job_application_id"
                      required
                      defaultValue=""
                      className="field w-auto"
                    >
                      <option value="" disabled>
                        Choose an application…
                      </option>
                      {applications.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.company}, {a.role}
                        </option>
                      ))}
                    </select>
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
        <section aria-labelledby="recent" className="mt-10">
          <h2 id="recent" className="font-serif text-xl font-semibold">
            Recent emails about jobs
          </h2>
          <div className="overflow-x-auto">
            <table className="mt-3 w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-ink text-graphite">
                  <th scope="col" className="py-2 pr-4 font-normal">Received</th>
                  <th scope="col" className="py-2 pr-4 font-normal">Subject</th>
                  <th scope="col" className="py-2 pr-4 font-normal">Read as</th>
                  <th scope="col" className="py-2 font-normal">Application</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((e) => (
                  <tr key={e.id} className="border-b border-rule align-top">
                    <td className="py-2 pr-4 whitespace-nowrap">{formatDate(e.received_at)}</td>
                    <td className="py-2 pr-4" title={e.classification_reason ?? undefined}>
                      {e.subject}
                    </td>
                    <td className="py-2 pr-4">{statusName(e.detected_status)}</td>
                    <td className="py-2">
                      {e.job_application_id ? (
                        <Link href={`/applications/${e.job_application_id}`} className="text-blue-pencil">
                          {companyOf.get(e.job_application_id) ?? `#${e.job_application_id}`}
                        </Link>
                      ) : (
                        <span className="text-amber">Not placed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function Account({ account: a }: { account: EmailAccount }) {
  const name = NAMES[a.provider];
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 py-4">
      <div className="max-w-prose">
        <p className="font-semibold">{name}</p>
        {a.connected ? (
          <p className="text-sm">
            Reading {a.account}
            {a.last_sync_at ? `, last checked ${formatTime(a.last_sync_at)}` : ", not checked yet"}.
          </p>
        ) : a.configured ? (
          <p className="text-sm text-graphite">Ready to connect. You&apos;ll sign in with {name} directly.</p>
        ) : (
          <details className="text-sm text-graphite">
            <summary className="cursor-pointer">Needs a setup of about 15 minutes, once</summary>
            <p className="mt-2">
              {name} only lets apps read mail that are registered with them, so you register your own copy of
              Stint. {a.setup_hint}
            </p>
            <p className="mt-2">
              Both go in the file <code className="font-mono">backend/.env</code> in Stint&apos;s folder. Then
              quit Stint and open it again.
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
        a.configured && <ConnectButton provider={a.provider} label={`Connect ${name}`} />
      )}
    </li>
  );
}
