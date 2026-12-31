import type { ReactNode } from "react";

const MARKS = {
  done: "M20 6 9 17l-5-5",
  soon: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0Z",
  attention: "m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3ZM12 9v4m0 4h.01",
};

/** Says, also without colour, whether something is done, coming up, or needs you. A word always follows. */
export function Mark({ name, className = "size-3.5" }: { name: keyof typeof MARKS; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`shrink-0 fill-none stroke-current stroke-2 ${className}`}>
      <path strokeLinecap="round" strokeLinejoin="round" d={MARKS[name]} />
    </svg>
  );
}

const TONE = { done: "chip-good", soon: "chip-soon", attention: "chip-attention font-semibold" };

/** A fact in a word or two. A mark says how it stands, in its own colour. */
export function Chip({
  mark,
  wrong = false,
  children,
}: {
  mark?: keyof typeof MARKS;
  wrong?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={`chip ${wrong ? "chip-attention font-semibold" : mark ? TONE[mark] : ""}`}>
      {mark && <Mark name={mark} />}
      {/* One box, or the space between the words and a number in them would be the gap of the chip. */}
      <span>{children}</span>
    </span>
  );
}
