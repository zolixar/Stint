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

/** For the browser's own bars, in the colour of the page: `--canvas-app` in globals.css. */
export const THEME_COLOR = { light: "#f4f6fa", dark: "#121318" };

/** Puts light or dark on the page. In THEME_SCRIPT too, which can't call it. */
export function showTheme(theme: keyof typeof THEME_COLOR) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[theme]);
}

/**
 * Runs in <head>, before the first paint, so that the page never flashes. It adds the theme-color
 * tag too: React would put back the light one when it takes over the page.
 */
export const THEME_SCRIPT = `try{var d=document.documentElement.dataset,a=localStorage.getItem("${APPEARANCE_KEY}"),c=localStorage.getItem("${ACCENT_KEY}");d.theme=a==="dark"||a==="auto"&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";if(c&&${JSON.stringify(ACCENTS)}.includes(c))d.accent=c}catch{}var m=document.createElement("meta");m.name="theme-color";m.content=${JSON.stringify(THEME_COLOR)}[document.documentElement.dataset.theme];document.head.append(m)`;
