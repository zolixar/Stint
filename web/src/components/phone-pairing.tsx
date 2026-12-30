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
      <div className="mt-5 flex flex-wrap items-start gap-6 rounded-[20px] border border-hair bg-ground/60 p-5">
        {/* Always black-on-white quiet zone so cameras scan reliably in dark mode. */}
        <div className="rounded-[16px] bg-white p-3 shadow-[var(--shadow-lift)]">
          <svg
            role="img"
            aria-label="Pairing code"
            viewBox={`0 0 ${size} ${size}`}
            shapeRendering="crispEdges"
            className="w-56"
          >
            <path d={d} className="fill-[#1C1C1E]" />
          </svg>
        </div>
        <div className="max-w-sm">
          <p className="eyebrow mb-2">Scan on same Wi-Fi</p>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-ink">
            <li>Put your iPhone on the same Wi-Fi as this Mac and open Stint there.</li>
            <li>Tap Scan the code and point it here. The Camera app works too.</li>
            <li>Check that it names this Mac, then tap Pair.</li>
          </ol>
          <p className="mt-4 text-xs text-ink-muted">
            The code works once and expires in 10 minutes. Treat it like a password.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-quiet"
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
            <button type="button" className="btn-quiet" onClick={() => setPairing(null)}>
              Hide code
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-3 text-sm text-red-pencil">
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
          <p className="mb-3 font-display text-sm font-semibold text-brand-lift">
            Paired with {pairedDevice.name}.
          </p>
        )}
        {pairing && expired && (
          <p className="mb-3 text-sm text-amber">That code expired. Show a new one to try again.</p>
        )}
      </div>
      <button type="button" className="btn" disabled={pending} onClick={show}>
        {pending ? "Making a code…" : devices.length ? "Pair another iPhone" : "Pair an iPhone"}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-pencil">
          {error}
        </p>
      )}
    </div>
  );
}
