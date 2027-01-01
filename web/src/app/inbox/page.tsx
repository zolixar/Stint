import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { assignEmail, disconnectEmail } from "@/app/actions";
import { Chip } from "@/components/chip";
import { ActionForm, ApplicationSelect, SubmitButton } from "@/components/forms";
import { ConnectButton, SyncForm } from "@/components/inbox-controls";
import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api/client";
import { STATUS_LABEL, type ApplicationStatus, type EmailAccount, type EmailEvent } from "@/lib/api/types";
import { formatTime } from "@/lib/format";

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
        Stint reads mail to find application updates, and can move an application to its next stage. It saves
        details such as the sender, subject, date and a short phrase that explains the match. You can also skip this
        and set the stages yourself.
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
  const jobOf = new Map(applications.map((a) => [a.id, `${a.company}, ${a.role}`]));
  const options = applications.map(({ id, company, role, sample }) => ({ id, company, role, sample }));

  const mailboxes = (
    <ul className="divide-y divide-hairline">
      {accounts.map((a) => (
        <Account key={a.provider} account={a} />
      ))}
    </ul>
  );

  return (
    <div className="mt-6 space-y-6">
      {connected ? (
        <section aria-labelledby="accounts" className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <h2 id="accounts" className="title-section">
                Mailbox connected
              </h2>
              <p className="mt-0.5 text-sm text-ink-muted tabular">
                {accounts
                  .filter((a) => a.connected)
                  .map((a) => `${a.account}, ${a.last_sync_at ? `checked ${formatTime(a.last_sync_at)}` : "not checked yet"}`)
                  .join("; ")}
              </p>
            </div>
            <SyncForm />
          </div>
          <details className="mt-3 border-t border-hairline pt-3 text-sm">
            <summary className="w-fit cursor-pointer font-medium">Manage mailboxes</summary>
            <div className="mt-3">{mailboxes}</div>
          </details>
        </section>
      ) : (
        <section aria-labelledby="accounts" className="card p-5 sm:p-6">
          <h2 id="accounts" className="title-card">
            Connect a mailbox
          </h2>
          <div className="mt-4">{mailboxes}</div>
        </section>
      )}
      {!connected && <Privacy />}

      {unmatched.length > 0 && (
        <section aria-labelledby="unmatched" className="card p-5 sm:p-6">
          <h2 id="unmatched" className="title-card tabular">
            Emails to place ({unmatched.length})
          </h2>
          <p className="mt-1 max-w-prose text-sm text-ink-muted">
            These look like they&apos;re about a job, but Stint can&apos;t tell which. Once you pick one, its stage can
            change to what the email says.
          </p>
          <ul className="mt-4 divide-y divide-hairline">
            {unmatched.map((e) => (
              <li key={e.id} className="py-4 first:pt-0 last:pb-0">
                <Message email={e} />
                {applications.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-muted">
                    <Link href="/applications/new" className="link">
                      Add the job
                    </Link>{" "}
                    first, then link this email to it.
                  </p>
                ) : (
                  <Assign email={e} options={options} label="Link email" />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="recent" className="card p-5 sm:p-6">
          <h2 id="recent" className="title-card">
            Recent emails about jobs
          </h2>
          <ul className="mt-4 divide-y divide-hairline">
            {recent.map((e) => (
              <li key={e.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-1.5">
                  <div className="min-w-0 flex-1 basis-72">
                    <Message email={e} />
                  </div>
                  <p className="text-sm">
                    {e.job_application_id ? (
                      <Link href={`/applications/${e.job_application_id}`} className="link">
                        {jobOf.get(e.job_application_id) ?? "A deleted job"}
                      </Link>
                    ) : (
                      <Chip mark="attention">Not placed</Chip>
                    )}
                  </p>
                </div>
                {e.job_application_id && options.length > 1 && (
                  <details className="mt-1.5 text-sm">
                    <summary className="link w-fit cursor-pointer">Change application</summary>
                    <p className="mt-2 max-w-prose text-ink-muted">
                      Stint takes back what this email did to {jobOf.get(e.job_application_id) ?? "the first job"}, and
                      applies it to the other one. Both stages can change. Check them afterwards.
                    </p>
                    <Assign
                      email={e}
                      options={options.filter((o) => o.id !== e.job_application_id)}
                      label="Move email"
                    />
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {connected && <Privacy />}
    </div>
  );
}

function Message({ email: e }: { email: EmailEvent }) {
  const [, quote] = /: "([\s\S]*)"$/.exec(e.classification_reason ?? "") ?? [];
  return (
    <>
      <p className="font-semibold text-ink break-words">{e.subject}</p>
      <p className="mt-0.5 text-xs text-ink-muted tabular">
        {e.sender}, {formatTime(e.received_at)}
      </p>
      <p className="mt-1 text-sm text-ink">
        Read as <strong className="font-semibold">{statusName(e.detected_status)}</strong>
      </p>
      {(quote || e.match_reason) && (
        <details className="mt-1 text-sm">
          <summary className="w-fit cursor-pointer text-ink-muted">Why this match?</summary>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-ink-muted">
            {quote && <li>The email says “{quote}”.</li>}
            {e.match_reason && <li>The job: {e.match_reason}.</li>}
          </ul>
        </details>
      )}
    </>
  );
}

function Assign({
  email: e,
  options,
  label,
}: {
  email: EmailEvent;
  options: { id: number; company: string; role: string; sample: boolean }[];
  label: string;
}) {
  return (
    <ActionForm action={assignEmail} className="mt-3 flex flex-wrap items-center gap-2">
      <input type="hidden" name="event_id" value={e.id} />
      <ApplicationSelect label={`Application for "${e.subject}"`} value={null} applications={options} required />
      <SubmitButton quiet pending="Saving…">
        {label}
      </SubmitButton>
    </ActionForm>
  );
}

/** What backend/app/services/email does, in words. */
function Privacy() {
  return (
    <details className="text-sm text-ink-muted">
      <summary className="w-fit cursor-pointer font-medium text-ink">What Stint does with your mail</summary>
      <ul className="mt-2 max-w-prose list-disc space-y-1 pl-5">
        <li>It can only read. It can&apos;t send, change or delete anything.</li>
        <li>Fixed rules on this Mac decide what an email says. No AI model sees your mail.</li>
        <li>
          Of an email about a job it saves the sender, subject, date, the phrase that gave it away and why it belongs to
          that job. The rest of the text isn&apos;t kept.
        </li>
        <li>It also keeps the IDs of the emails it has read, so that it doesn&apos;t read them again.</li>
        <li>While Stint is open it can check by itself. How often is set in its .env file.</li>
      </ul>
    </details>
  );
}

function Account({ account: a }: { account: EmailAccount }) {
  const name = NAMES[a.provider];
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
      <div className="max-w-prose">
        <div className="flex items-center gap-2.5">
          <p className="font-semibold text-ink">{name}</p>
          {a.connected && <Chip mark="done">Connected</Chip>}
        </div>
        {a.error ? (
          <p className="mt-1 text-sm text-alert">{a.error}</p>
        ) : a.connected ? (
          <p className="mt-1 text-sm text-ink-muted tabular">
            Reading <strong className="font-medium text-ink">{a.account}</strong>
            {a.last_sync_at ? `, last checked ${formatTime(a.last_sync_at)}` : ", not checked yet"}.
          </p>
        ) : a.configured ? (
          <p className="mt-1 text-sm text-ink-muted">Ready to connect. You&apos;ll sign in with {name} directly.</p>
        ) : (
          <details className="mt-1 text-sm text-ink-muted">
            <summary className="cursor-pointer font-medium">
              Needs a setup of about 15 minutes, once
            </summary>
            <p className="mt-2">
              {name} only lets apps read mail that are registered with them, so you register your own copy of
              Stint. {a.setup_hint}
            </p>
            <p className="mt-2">
              {a.provider === "gmail" ? "Both go" : "It goes"} in the file{" "}
              <code className="code">backend/.env</code> in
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
