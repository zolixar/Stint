import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { removePhone, setPhoneAccess } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { PhonePairing } from "@/components/phone-pairing";
import { api, unwrap } from "@/lib/api/client";
import { formatDate, formatTime } from "@/lib/format";

export const metadata: Metadata = { title: "Phone" };

export default function PhonePage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Phone">
        Have the PDF you sent and the job description on your iPhone, with follow-up reminders. It all
        works without a connection and catches up when you&apos;re back on this Mac&apos;s Wi-Fi.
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
    <div className="mt-8 space-y-6">
      <section
        aria-labelledby="access"
        className={`card-glass p-6 ${access.running ? "card-glass-accent" : access.error ? "card-glass-danger" : ""}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="access" className="heading-section">
            {access.running
              ? "Phone access is on"
              : access.enabled
                ? "Phone access couldn't start"
                : "Phone access is off"}
          </h2>
          <span className={access.running ? "pill pill-green" : access.error ? "pill pill-red" : "pill"}>
            {access.running ? "LAN HTTPS Active" : access.error ? "Error" : "Off"}
          </span>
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
            className="mt-4 rounded-[14px] border border-[rgba(255,69,58,0.28)] bg-red-wash px-4 py-3 text-sm text-red-pencil"
          >
            {access.error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          {!access.running && (
            <ActionForm action={setPhoneAccess} aria-label="Turn on phone access">
              <input type="hidden" name="enabled" value="true" />
              <SubmitButton pending="Turning on…">
                {access.enabled ? "Try again" : "Turn on phone access"}
              </SubmitButton>
            </ActionForm>
          )}
          {(access.running || access.enabled) && (
            <ActionForm action={setPhoneAccess} aria-label="Turn off phone access">
              <input type="hidden" name="enabled" value="false" />
              <SubmitButton quiet pending="Turning off…">
                Turn off phone access
              </SubmitButton>
            </ActionForm>
          )}
        </div>
      </section>

      {(access.running || access.devices.length > 0) && (
        <section aria-labelledby="phones" className="card-glass p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 id="phones" className="heading-section">
              Paired phones
            </h2>
            <span className="pill tabular">{access.devices.length}</span>
          </div>
          {access.devices.length === 0 ? (
            <p className="mt-2 text-sm text-ink-muted">No phone is paired yet.</p>
          ) : (
            <ul className="mt-4 divide-y divide-hair-soft">
              {access.devices.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
                  <div>
                    <p className="font-display font-semibold text-ink">{d.name}</p>
                    <p className="mt-0.5 text-xs text-ink-muted tabular">
                      Paired {formatDate(d.created_at)},{" "}
                      {d.last_seen_at ? `last synced ${formatTime(d.last_seen_at)}` : "not synced yet"}
                    </p>
                  </div>
                  <ActionForm action={removePhone}>
                    <input type="hidden" name="device_id" value={d.id} />
                    <SubmitButton danger pending="Removing…">
                      Remove<span className="sr-only"> {d.name}</span>
                    </SubmitButton>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
          {access.devices.length > 0 && (
            <p className="mt-3 max-w-prose text-xs text-ink-faint">
              A removed phone is cut off right away, and erases its copies the next time it reaches
              this Mac. Until then, what it already downloaded stays on it.
            </p>
          )}
          {access.running && <PhonePairing devices={access.devices.map(({ id, name }) => ({ id, name }))} />}
        </section>
      )}
    </div>
  );
}
