import { describe, expect, it } from "vitest";

import { ACCENTS, ACCENT_KEY, APPEARANCE_KEY, THEME_SCRIPT, nextAppearance, toAccent, toAppearance } from "./theme";

/** What the script in <head> puts on the page, for the saved choices and what the computer prefers. */
function first(saved: Record<string, string>, prefersDark: boolean) {
  const document = { documentElement: { dataset: { theme: "light" } as Record<string, string> } };
  const localStorage = { getItem: (key: string) => saved[key] ?? null };
  const matchMedia = () => ({ matches: prefersDark });
  new Function("document", "localStorage", "matchMedia", THEME_SCRIPT)(document, localStorage, matchMedia);
  return document.documentElement.dataset;
}

const firstTheme = (saved: string | null, prefersDark: boolean) =>
  first(saved === null ? {} : { [APPEARANCE_KEY]: saved }, prefersDark).theme;

describe("theme", () => {
  it("is light until something else is chosen", () => {
    expect(firstTheme(null, true)).toBe("light");
    expect(firstTheme("nonsense", true)).toBe("light");
    expect(toAppearance(null)).toBe("light");
    expect(toAppearance("nonsense")).toBe("light");
  });

  it("keeps a saved choice, whatever the computer prefers", () => {
    expect(firstTheme("dark", false)).toBe("dark");
    expect(firstTheme("light", true)).toBe("light");
  });

  it("follows the computer when asked to", () => {
    expect(firstTheme("auto", true)).toBe("dark");
    expect(firstTheme("auto", false)).toBe("light");
  });

  it("steps through light, dark and system", () => {
    expect(nextAppearance("light")).toBe("dark");
    expect(nextAppearance("dark")).toBe("auto");
    expect(nextAppearance("auto")).toBe("light");
  });
});

describe("accent", () => {
  it("is black and white until one is chosen", () => {
    expect(first({}, false).accent).toBeUndefined();
    expect(first({ [ACCENT_KEY]: "nonsense" }, false).accent).toBeUndefined();
    expect(toAccent(null)).toBe("ink");
    expect(toAccent("nonsense")).toBe("ink");
  });

  it("is on the page before the first paint, whatever the theme", () => {
    for (const accent of ACCENTS) {
      expect(first({ [ACCENT_KEY]: accent, [APPEARANCE_KEY]: "dark" }, false)).toEqual({ theme: "dark", accent });
      expect(toAccent(accent)).toBe(accent);
    }
  });
});
