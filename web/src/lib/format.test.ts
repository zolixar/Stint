import { describe, expect, it } from "vitest";

import {
  dayDelta,
  formatDate,
  listJoin,
  ordinal,
  parsePositiveInt,
  plural,
  relativeDays,
  safeHttpUrl,
  shortSha,
  webAddress,
} from "./format";

describe("formatDate", () => {
  const now = new Date("2026-06-15T12:00:00Z");

  it("omits the year for dates in the current year and includes it otherwise", () => {
    expect(formatDate("2026-03-04T12:00:00Z", now)).toBe("Mar 4");
    expect(formatDate("2025-11-20T12:00:00Z", now)).toBe("Nov 20, 2025");
    expect(formatDate(null, now)).toBe("");
    expect(formatDate(undefined, now)).toBe("");
  });
});

describe("dayDelta and relativeDays", () => {
  const now = new Date("2026-06-15T12:00:00");

  it("computes calendar day differences regardless of time of day", () => {
    expect(dayDelta("2026-06-15T23:59:00", now)).toBe(0);
    expect(dayDelta("2026-06-14T00:01:00", now)).toBe(-1);
    expect(dayDelta("2026-06-18T09:00:00", now)).toBe(3);
  });

  it("formats past, present and future relative days", () => {
    expect(relativeDays(null, now)).toBe("");
    expect(relativeDays("2026-06-15T09:00:00", now)).toBe("today");
    expect(relativeDays("2026-06-14T09:00:00", now)).toBe("yesterday");
    expect(relativeDays("2026-06-16T09:00:00", now)).toBe("tomorrow");
    expect(relativeDays("2026-06-10T09:00:00", now)).toBe("5 days ago");
    expect(relativeDays("2026-06-20T09:00:00", now)).toBe("in 5 days");
  });
});

describe("plural, listJoin, ordinal and shortSha", () => {
  it("pluralizes regular and irregular nouns", () => {
    expect(plural(1, "bullet")).toBe("1 bullet");
    expect(plural(0, "bullet")).toBe("0 bullets");
    expect(plural(2, "entry", "entries")).toBe("2 entries");
    expect(plural(1, "entry", "entries")).toBe("1 entry");
  });

  it("joins lists in plain English", () => {
    expect(listJoin([])).toBe("");
    expect(listJoin(["a"])).toBe("a");
    expect(listJoin(["a", "b"])).toBe("a and b");
    expect(listJoin(["a", "b", "c"])).toBe("a, b and c");
  });

  it("formats ordinals including teens", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "23rd",
    ]);
  });

  it("truncates SHA-256 hashes to 10 characters", () => {
    expect(shortSha("0123456789abcdef")).toBe("0123456789");
    expect(shortSha(null)).toBe("");
  });

  it("parses strictly positive base-10 integers", () => {
    expect(parsePositiveInt("1")).toBe(1);
    expect(parsePositiveInt("42")).toBe(42);
    expect(parsePositiveInt("0")).toBeNull();
    expect(parsePositiveInt("-5")).toBeNull();
    expect(parsePositiveInt("1e5")).toBeNull();
    expect(parsePositiveInt("3.14")).toBeNull();
    expect(parsePositiveInt("99999999999999999999")).toBeNull();
    expect(parsePositiveInt(" ")).toBeNull();
  });

  it("accepts only http(s) URLs in safeHttpUrl", () => {
    expect(safeHttpUrl("https://jobs.example.com/1")?.href).toBe("https://jobs.example.com/1");
    expect(safeHttpUrl("http://example.com/a?b=1")?.href).toBe("http://example.com/a?b=1");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("not a url")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });

  it("completes a web address that lacks its https://", () => {
    expect(webAddress("company.com/jobs/123")?.href).toBe("https://company.com/jobs/123");
    expect(webAddress("  www.company.com ")?.href).toBe("https://www.company.com/");
    expect(webAddress("company.com:8443/a")?.href).toBe("https://company.com:8443/a");
    expect(webAddress("http://localhost:3000/a")?.href).toBe("http://localhost:3000/a");
    expect(webAddress("HTTPS://company.com")?.href).toBe("https://company.com/");
    for (const other of ["", "hello", "two words", "javascript:alert(1)", "mailto:me@company.com", "ftp://a.com"]) {
      expect(webAddress(other)).toBeNull();
    }
  });
});
