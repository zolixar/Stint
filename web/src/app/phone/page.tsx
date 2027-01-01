import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { removePhone, setPhoneAccess } from "@/app/actions";
import { Chip } from "@/components/chip";
import { ActionForm, ConfirmDeleteForm, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { PhonePairing } from "@/components/phone-pairing";
import { api, unwrap } from "@/lib/api/client";
import { formatDate, formatTime } from "@/lib/format";

export const metadata: Metadata = { title: "Phone" };

export default function PhonePage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Phone">
        Have each job&apos;s PDF and description on your iPhone, with follow-up reminders. It all works without a
        connection and catches up when you&apos;re back on this Mac&apos;s Wi-Fi.
      </PageHeader>
      <Suspense fallback={<p className="mt-8 text-sm text-ink-muted">Checking phone access…</p>}>
        <PhoneView />
      </Suspense>
    </div>
  );
}

async function PhoneView() {
  await connection();
  const access = await unwrap(api.GET("/api/mobile"));

  return (
    <div className="mt-6 space-y-6">
      <section
        aria-labelledby="access"
        className="card p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="access" className="title-card">
            {access.running
              ? "Phone access is on"
              : access.enabled
                ? "Phone access couldn't start"
                : "Phone access is off"}
          </h2>
          <Chip mark={access.running ? "done" : undefined} wrong={!access.running && Boolean(access.error)}>
            {access.running ? "Active on Wi-Fi" : access.error ? "Error" : "Off"}
          </Chip>
        </div>
        {access.running ? (
          <p className="mt-2 max-w-prose text-sm text-ink-muted">
            Your phone talks to this Mac directly, over an encrypted connection, while Stint is open.
            Nothing goes through the internet.
          </p>
        ) : (
          <p className="mt-2 max-w-prose text-sm text-ink-muted">
            Turn it on to pair your iPhone over your own Wi-Fi. Phones you haven&apos;t paired can&apos;t
            read anything, and your full resume and emails never go to the phone.
          </p>
        )}
        {access.error && (
          <p
            role="alert"
            className="mt-4 rounded-row bg-surface px-4 py-3 text-sm text-alert"
          >
            {access.error}
          </p>
        )}
        {access.running ? (
          <PhonePairing devices={access.devices.map(({ id, name }) => ({ id, name }))} />
        ) : (
          <ActionForm action={setPhoneAccess} aria-label="Turn on phone access" className="mt-5">
            <input type="hidden" name="enabled" value="true" />
            <SubmitButton pending="Turning on…">
              {access.enabled ? "Try again" : "Turn on phone access"}
            </SubmitButton>
          </ActionForm>
        )}
      </section>

      {(access.running || access.devices.length > 0) && (
        <section aria-labelledby="phones" className="card p-5 sm:p-6">
          <h2 id="phones" className="title-section tabular">
            Paired phones ({access.devices.length})
          </h2>
          {access.devices.length === 0 ? (
            <p className="mt-2 text-sm text-ink-muted">No phone is paired yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-hairline">
              {access.devices.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="font-semibold break-words text-ink">{d.name}</p>
                    <p className="mt-0.5 text-xs text-ink-muted tabular">
                      Paired {formatDate(d.created_at)},{" "}
                      {d.last_seen_at ? `last synced ${formatTime(d.last_seen_at)}` : "not synced yet"}
                    </p>
                  </div>
                  <ConfirmDeleteForm
                    action={removePhone}
                    hiddenName="device_id"
                    hiddenValue={d.id}
                    consequence={
                      <p>
                        <strong className="font-semibold">Remove {d.name}?</strong> Sync stops now. Downloaded files stay
                        on that iPhone until it reconnects.
                      </p>
                    }
                    label={
                      <>
                        Remove<span className="sr-only"> {d.name}</span>
                      </>
                    }
                    confirmLabel="Remove"
                    pending="Removing…"
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(access.running || access.enabled) && (
        <ActionForm action={setPhoneAccess} aria-label="Turn off phone access">
          <input type="hidden" name="enabled" value="false" />
          <p className="mb-3 max-w-prose text-sm text-ink-muted">
            Turning it off stops every phone from syncing. They stay paired, and keep what they have.
          </p>
          <SubmitButton quiet pending="Turning off…">
            Turn off phone access
          </SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}
