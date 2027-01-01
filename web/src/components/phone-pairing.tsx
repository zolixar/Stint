"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { startPairing } from "@/app/actions";
import type { Pairing } from "@/lib/api/types";
import { qrPath } from "@/lib/qr";

type Device = { id: number; name: string };

/** Shows a one-time QR code and watches for the phone to turn up in the device list. */
export function PhonePairing({ devices }: { devices: Device[] }) {
  const router = useRouter();
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [knownIds, setKnownIds] = useState<number[]>([]);
  const [pairedDevice, setPairedDevice] = useState<Device | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const latestDevices = useRef(devices);

  useEffect(() => {
    latestDevices.current = devices;
  }, [devices]);

  const waiting = pairing !== null && !expired;

  const arrived = waiting ? devices.find((d) => !knownIds.includes(d.id)) : undefined;
  if (arrived) {
    setPairedDevice(arrived);
    setPairing(null);
  }

  useEffect(() => {
    if (!waiting) return;
    const left = new Date(pairing.expires_at).getTime() - Date.now();
    const poll = setInterval(() => router.refresh(), 2000);
    const end = setTimeout(() => setExpired(true), Math.max(left, 0));
    return () => {
      clearInterval(poll);
      clearTimeout(end);
    };
  }, [waiting, pairing, router]);

  const show = () =>
    start(async () => {
      setError(null);
      setCopied(false);
      const res = await startPairing();
      if (!res.pairing) {
        setError(res.error ?? "Couldn't make a pairing code.");
        return;
      }
      setKnownIds(latestDevices.current.map((d) => d.id));
      setExpired(false);
      setPairedDevice(null);
      setPairing(res.pairing);
    });

  if (waiting) {
    const { size, d } = qrPath(pairing.qr);
    return (
      <div className="inset mt-5 flex flex-wrap items-start gap-6 p-4 sm:p-5">
        {/* Always black-on-white quiet zone so cameras scan reliably in dark mode. */}
        <div className="rounded-row bg-page p-6">
          <svg
            role="img"
            aria-label="Pairing code"
            viewBox={`0 0 ${size} ${size}`}
            shapeRendering="crispEdges"
            className="w-52 max-w-full"
          >
            <path d={d} className="fill-page-ink" />
          </svg>
        </div>
        <div className="max-w-sm min-w-0 flex-1 basis-60">
          <h3 className="mb-2 text-sm font-semibold text-ink">Scan it on the same Wi-Fi</h3>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-ink">
            <li>Put your iPhone on the same Wi-Fi as this Mac and open Stint there.</li>
            <li>Tap Scan the code and point it here. The Camera app works too.</li>
            <li>Check that it names this Mac, then tap Pair.</li>
          </ol>
          <p className="mt-4 text-sm text-ink tabular">
            The code works once, until{" "}
            {new Date(pairing.expires_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            Treat it like a password. Hiding it here doesn&apos;t cancel it.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(pairing.link);
                  setCopied(true);
                } catch {
                  setError("Couldn't copy the link. Scan the code instead.");
                }
              }}
            >
              {copied ? "Link copied" : "Copy link"}
            </button>
            <button type="button" className="btn" onClick={() => setPairing(null)}>
              Hide code
            </button>
          </div>
          {error && (
            <p role="alert" className="field-error">
              {error}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-5">
      <div aria-live="polite">
        {pairedDevice && devices.some((d) => d.id === pairedDevice.id) && (
          <p className="mb-3 text-sm font-semibold">
            Paired with {pairedDevice.name}.
          </p>
        )}
        {pairing && expired && (
          <p className="mb-3 text-sm">That code expired. Show a new one to try again.</p>
        )}
      </div>
      <button type="button" className="btn btn-primary" disabled={pending} onClick={show}>
        {pending ? "Making a code…" : devices.length ? "Pair another iPhone" : "Pair an iPhone"}
      </button>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
