/** Light is the default. "auto" follows the computer. */
export const APPEARANCES = ["light", "dark", "auto"] as const;
export type Appearance = (typeof APPEARANCES)[number];

/** "ink" is black and white, the default. The colours themselves are in globals.css. */
export const ACCENTS = ["ink", "blue", "teal", "green", "purple", "pink"] as const;
export type Accent = (typeof ACCENTS)[number];

export const APPEARANCE_KEY = "stint-theme";
export const ACCENT_KEY = "stint-accent";

export function toAppearance(saved: string | null): Appearance {
  return APPEARANCES.find((a) => a === saved) ?? "light";
}

export function nextAppearance(current: Appearance): Appearance {
  return APPEARANCES[(APPEARANCES.indexOf(current) + 1) % APPEARANCES.length];
}

export function toAccent(saved: string | null): Accent {
  return ACCENTS.find((a) => a === saved) ?? "ink";
}

/** Runs in <head>, before the first paint, so that the page never flashes. */
export const THEME_SCRIPT = `try{var d=document.documentElement.dataset,a=localStorage.getItem("${APPEARANCE_KEY}"),c=localStorage.getItem("${ACCENT_KEY}");d.theme=a==="dark"||a==="auto"&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";if(c&&${JSON.stringify(ACCENTS)}.includes(c))d.accent=c}catch{}`;
