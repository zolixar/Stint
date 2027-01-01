import { describe, expect, it } from "vitest";

import { keywordPattern } from "./keywords";

const has = (text: string, term: string) => keywordPattern(term).test(text);

describe("keywords", () => {
  it("doesn't take a common word for a short term", () => {
    expect(has("Helped teams go live and rest, with ai pr review", "Go")).toBe(false);
    for (const [text, term] of [
      ["the rest of the team", "REST"],
      ["Mail r and c", "R"],
      ["vitamin c", "C"],
      ["said ai slowly", "AI"],
      ["a ui", "UI"],
    ]) {
      expect(has(text, term)).toBe(false);
      expect(has(`Knows ${term} well`, term)).toBe(true);
    }
  });

  it("finds longer terms in any case, as whole words", () => {
    expect(has("postgresql and kafka", "PostgreSQL")).toBe(true);
    expect(has("JavaScript", "Java")).toBe(false);
    expect(has("C++ and C#", "C")).toBe(false);
    expect(has("Node.js services", "Node.js")).toBe(true);
  });

  it("knows Go the language from going", () => {
    expect(has("Go-to-market plans", "Go")).toBe(false);
    expect(has("Services in Go, mostly", "Go")).toBe(true);
  });
});
