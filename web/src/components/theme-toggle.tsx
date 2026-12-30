"use client";

import { useSyncExternalStore } from "react";

import { APPEARANCE_KEY, nextAppearance, toAppearance, type Appearance } from "@/lib/theme";

const EVENT = "stint-theme-change";
const DARK = "(prefers-color-scheme: dark)";

/** The choice of this visit, for browsers that don't let Stint save one. */
let unsaved: Appearance | null = null;

function read(): Appearance {
  if (unsaved) return unsaved;
  try {
    return toAppearance(localStorage.getItem(APPEARANCE_KEY));
  } catch {
    return "light";
  }
}

function apply(appearance: Appearance) {
  const dark = appearance === "dark" || (appearance === "auto" && matchMedia(DARK).matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

/** The page also follows a choice made in another tab, and the computer when that's the choice. */
function subscribe(onStoreChange: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== APPEARANCE_KEY) return;
    apply(read());
    onStoreChange();
  };
  const onSystem = () => apply(read());
  const system = matchMedia(DARK);
  window.addEventListener(EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  system.addEventListener("change", onSystem);
  return () => {
    window.removeEventListener(EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
    system.removeEventListener("change", onSystem);
  };
}

const NAME: Record<Appearance, string> = { light: "Light", dark: "Dark", auto: "System" };

const ICON: Record<Appearance, string> = {
  light:
    "M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41",
  dark: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z",
  auto: "M4 4h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 16H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 4ZM8 20h8m-4-4v4",
};

/** Steps through light, dark and the system's setting. */
export function ThemeToggle() {
  const appearance = useSyncExternalStore(subscribe, read, () => "light" as const);
  const next = nextAppearance(appearance);
  const label = `Appearance: ${NAME[appearance]}. Switch to ${NAME[next]}`;

  const step = () => {
    try {
      localStorage.setItem(APPEARANCE_KEY, next);
    } catch {
      unsaved = next;
    }
    apply(next);
    window.dispatchEvent(new Event(EVENT));
  };

  return (
    <button type="button" onClick={step} aria-label={label} title={label} className="icon-button">
      <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-none stroke-current stroke-[1.9]">
        <path strokeLinecap="round" strokeLinejoin="round" d={ICON[appearance]} />
      </svg>
    </button>
  );
}
