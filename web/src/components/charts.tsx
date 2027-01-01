import { useId, type CSSProperties } from "react";

/** A share, from 0 to 1, as lit ticks. The number itself always has to be next to it. */
export function EnergyBar({ share, color }: { share: number; color: string }) {
  return (
    <span aria-hidden className="energy-bar">
      {share > 0 && <span style={{ "--share": share, "--bar": color } as CSSProperties} />}
    </span>
  );
}

const RADIUS = 43;
const WIDTH = 13;
const AROUND = 2 * Math.PI * RADIUS;

/** One share as a ring of glass, with what it says in the middle. */
export function GlassRing({ share, children }: { share: number; children: string }) {
  // Next keeps earlier pages in the document, so a fixed id could find the ring of another page.
  const id = useId();
  const full = share >= 1;
  // The round ends reach half a width past the arc on both sides, so it starts later and is shorter.
  const length = full ? AROUND : Math.max(0.01, share * AROUND - WIDTH);
  const turn = full ? -90 : (WIDTH / 2 / AROUND) * 360 - 90;
  const light = { gradientUnits: "userSpaceOnUse", gradientTransform: `rotate(${-turn} 60 60)` } as const;
  const arc = {
    className: "glass-ring-arc",
    cx: 60,
    cy: 60,
    r: RADIUS,
    strokeDasharray: `${length} ${AROUND}`,
    style: { "--arc": `${length}px` } as CSSProperties,
  };
  return (
    <div className="glass-ring">
      <svg aria-hidden viewBox="0 0 120 120" fill="none" strokeLinecap="round">
        <defs>
          <filter id={`${id}glow`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.5" />
          </filter>
          <linearGradient id={`${id}groove`} x1="0" y1="0" x2="0" y2="120" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="var(--ring-groove-top)" />
            <stop offset="1" stopColor="var(--ring-groove-bottom)" />
          </linearGradient>
          {/* Turned back, so the light comes from the top left wherever the arc starts. */}
          <linearGradient id={`${id}body`} x1="15" y1="10" x2="105" y2="110" {...light}>
            <stop offset="0" stopColor="var(--sig-metric-light)" />
            <stop offset="1" stopColor="var(--sig-metric)" />
          </linearGradient>
          <linearGradient id={`${id}shine`} x1="22" y1="10" x2="98" y2="110" {...light}>
            <stop offset="0" stopColor="white" stopOpacity="0.78" />
            <stop offset="0.45" stopColor="white" stopOpacity="0.14" />
            <stop offset="0.78" stopColor="black" stopOpacity="0.12" />
            <stop offset="1" stopColor="white" stopOpacity="0.34" />
          </linearGradient>
        </defs>
        <circle cx="60" cy="60" r={RADIUS} stroke={`url(#${id}groove)`} strokeWidth={WIDTH + 3} />
        <circle cx="60" cy="60" r={RADIUS + WIDTH / 2 + 1.5} stroke="var(--ring-rim)" strokeWidth="0.8" />
        {share > 0 && (
          <>
            <g transform={`translate(0 2.5) rotate(${turn} 60 60)`} filter={`url(#${id}glow)`} opacity="0.4">
              <circle {...arc} stroke="var(--sig-metric)" strokeWidth={WIDTH - 2} />
            </g>
            <g transform={`rotate(${turn} 60 60)`}>
              <circle {...arc} stroke={`url(#${id}body)`} strokeWidth={WIDTH} strokeOpacity="0.92" />
              <circle {...arc} stroke={`url(#${id}shine)`} strokeWidth={WIDTH * 0.54} />
            </g>
          </>
        )}
      </svg>
      <span className="glass-ring-hub">{children}</span>
    </div>
  );
}
