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

  // The code is spent once a new phone shows up while waiting, so drop it: removing that phone
  // later must not bring the old code back.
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
      <div className="mt-4 flex flex-wrap items-start gap-6">
        <svg
          role="img"
          aria-label="Pairing code"
          viewBox={`0 0 ${size} ${size}`}
          shapeRendering="crispEdges"
          className="w-64 border border-rule bg-sheet"
        >
          <path d={d} className="fill-ink" />
        </svg>
        <div className="max-w-sm">
          <ol className="list-decimal space-y-2 pl-5">
            <li>Install the Stint app on your iPhone and join the same Wi-Fi as this Mac.</li>
            <li>Point the iPhone&apos;s Camera app at this code and tap the Stint link.</li>
            <li>Check that the app names this Mac, then tap Pair.</li>
          </ol>
          <p className="mt-4 text-sm text-graphite">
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
              {copied ? "Link copied" : "Copy link instead"}
            </button>
            <button type="button" className="btn-quiet" onClick={() => setPairing(null)}>
              Hide code
            </button>
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-red-pencil">{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div aria-live="polite">
        {pairedDevice && devices.some((d) => d.id === pairedDevice.id) && (
          <p className="mb-3">Paired with {pairedDevice.name}.</p>
        )}
        {pairing && expired && <p className="mb-3">That code expired. Show a new one to try again.</p>}
      </div>
      <button type="button" className="btn" disabled={pending} onClick={show}>
        {pending ? "Making a code…" : devices.length ? "Pair another iPhone" : "Pair an iPhone"}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-red-pencil">{error}</p>}
    </div>
  );
}
