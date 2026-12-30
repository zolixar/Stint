"use client";

import { Mark } from "@/components/chip";
import { preference } from "@/lib/preference";
import { ACCENT_KEY, ACCENTS, toAccent, type Accent } from "@/lib/theme";

const [useAccent, chooseAccent] = preference(ACCENT_KEY, toAccent, (accent) => {
  document.documentElement.dataset.accent = accent;
});

const NAME: Record<Accent, string> = {
  ink: "Black and white",
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  purple: "Purple",
  pink: "Pink",
};

/** Takes effect as soon as you choose one. */
export function AccentSetting() {
  const chosen = useAccent();
  return (
    <fieldset className="mt-4 flex flex-wrap gap-2">
      <legend className="sr-only">Accent color</legend>
      {ACCENTS.map((accent) => (
        <label key={accent} className="swatch-choice">
          <input
            type="radio"
            name="accent"
            value={accent}
            checked={chosen === accent}
            onChange={() => chooseAccent(accent)}
            className="sr-only"
          />
          <span data-accent={accent} className="swatch">
            {chosen === accent && <Mark name="done" />}
          </span>
          {NAME[accent]}
        </label>
      ))}
    </fieldset>
  );
}
