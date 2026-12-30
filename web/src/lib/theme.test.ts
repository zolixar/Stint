import { describe, expect, it } from "vitest";

import { APPEARANCE_KEY, THEME_SCRIPT, nextAppearance, toAppearance } from "./theme";

/** The theme the page starts with, for a saved choice and what the computer prefers. */
function firstTheme(saved: string | null, prefersDark: boolean): string | undefined {
  const document = { documentElement: { dataset: { theme: "light" } as Record<string, string> } };
  const localStorage = { getItem: (key: string) => (key === APPEARANCE_KEY ? saved : null) };
  const matchMedia = () => ({ matches: prefersDark });
  new Function("document", "localStorage", "matchMedia", THEME_SCRIPT)(document, localStorage, matchMedia);
  return document.documentElement.dataset.theme;
}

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
