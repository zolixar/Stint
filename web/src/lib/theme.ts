/** Light is the default. "auto" follows the computer. */
export const APPEARANCES = ["light", "dark", "auto"] as const;
export type Appearance = (typeof APPEARANCES)[number];

export const APPEARANCE_KEY = "stint-theme";

export function toAppearance(saved: string | null): Appearance {
  return APPEARANCES.find((a) => a === saved) ?? "light";
}

export function nextAppearance(current: Appearance): Appearance {
  return APPEARANCES[(APPEARANCES.indexOf(current) + 1) % APPEARANCES.length];
}

/** Runs in <head>, before the first paint, so that the page never flashes. */
export const THEME_SCRIPT = `try{var a=localStorage.getItem("${APPEARANCE_KEY}");document.documentElement.dataset.theme=a==="dark"||a==="auto"&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch{}`;
