import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { removePhone, setPhoneAccess } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { PhonePairing } from "@/components/phone-pairing";
import { api, unwrap } from "@/lib/api/client";
import { formatDate, formatTime } from "@/lib/format";

export const metadata: Metadata = { title: "Phone" };

export default function PhonePage() {
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="font-serif text-3xl font-semibold tracking-tight">Phone</h1>
      <p className="mt-2 max-w-prose text-graphite">
        Carry your applications with you: the exact PDF and job description for each company,
        follow-up reminders, and status updates after an interview. It all works without a
        connection and catches up when your iPhone is back on the same Wi-Fi as this Mac.
      </p>
      <Suspense fallback={<p className="mt-8 text-graphite">Checking phone access…</p>}>
        <PhoneView />
      </Suspense>
    </div>
  );
}

async function PhoneView() {
  await connection();
  const access = await unwrap(api.GET("/api/mobile"));

  return (
    <>
      <section aria-labelledby="access" className="mt-8">
        <h2 id="access" className="font-serif text-xl font-semibold">
          {access.running
            ? "Phone access is on"
            : access.enabled
              ? "Phone access couldn't start"
              : "Phone access is off"}
        </h2>
        {access.running ? (
          <p className="mt-1 max-w-prose text-sm text-graphite">
            Paired phones can reach this Mac over an encrypted connection at{" "}
            <span className="font-mono">
              {access.hosts[0] ?? "this Mac"}:{access.port}
            </span>{" "}
            while Stint is running. Nothing goes through the internet.
          </p>
        ) : (
          <p className="mt-1 max-w-prose text-sm text-graphite">
            Turning it on lets phones you pair connect to this Mac over your local network. Phones
            you haven&apos;t paired can&apos;t read anything. Your master resume and emails are never
            sent.
          </p>
        )}
        {access.error && (
          <p role="alert" className="mt-3 border-l-2 border-red-pencil bg-red-wash px-3 py-2 text-sm text-red-pencil">
            {access.error}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {!access.running && (
            <ActionForm action={setPhoneAccess} aria-label="Turn on phone access">
              <input type="hidden" name="enabled" value="true" />
              <SubmitButton pending="Turning on…">
                {access.enabled ? "Retry starting phone access" : "Turn on phone access"}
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
        <section aria-labelledby="phones" className="mt-10">
          <h2 id="phones" className="font-serif text-xl font-semibold">
            Paired phones
          </h2>
          {access.devices.length === 0 ? (
            <p className="mt-1 text-graphite">No phone is paired yet.</p>
          ) : (
            <ul className="mt-3 border-t border-rule">
              {access.devices.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-rule py-3">
                  <div>
                    <p className="font-medium">{d.name}</p>
                    <p className="text-sm text-graphite">
                      Paired {formatDate(d.created_at)},{" "}
                      {d.last_seen_at ? `last synced ${formatTime(d.last_seen_at)}` : "not synced yet"}
                    </p>
                  </div>
                  <ActionForm action={removePhone}>
                    <input type="hidden" name="device_id" value={d.id} />
                    <SubmitButton quiet pending="Removing…">
                      Remove<span className="sr-only"> {d.name}</span>
                    </SubmitButton>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
          {access.devices.length > 0 && (
            <p className="mt-2 max-w-prose text-sm text-graphite">
              A removed phone is cut off right away, and erases its copies the next time it reaches
              this Mac. Until then, what it already downloaded stays on it.
            </p>
          )}
          {access.running && <PhonePairing devices={access.devices.map(({ id, name }) => ({ id, name }))} />}
        </section>
      )}
    </>
  );
}
