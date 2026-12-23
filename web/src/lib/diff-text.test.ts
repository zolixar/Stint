import { describe, expect, it } from "vitest";

import type { DiffStats } from "@/lib/api/types";

import { describeDiff } from "./diff-text";

const same: DiffStats = {
  bullets_unchanged: 10,
  bullets_edited: 0,
  bullets_moved: 0,
  bullets_removed: 0,
  entries_moved: 0,
  entries_removed: 0,
  header_changed: false,
  skills_moved: false,
  skills_removed: false,
};

describe("describeDiff", () => {
  it("handles missing or unchanged diffs", () => {
    expect(describeDiff(null)).toBe("The changes weren't recorded");
    expect(describeDiff(undefined)).toBe("The changes weren't recorded");
    expect(describeDiff(same)).toBe("Same as your full resume");
  });

  it("summarizes bullet changes without repeating the noun", () => {
    expect(describeDiff({ ...same, bullets_edited: 1 })).toBe("1 bullet edited");
    expect(describeDiff({ ...same, bullets_edited: 2, bullets_moved: 1, bullets_removed: 3 })).toBe(
      "2 bullets edited, 1 moved and 3 left out",
    );
  });

  it("combines bullet and entry changes", () => {
    expect(
      describeDiff({ ...same, bullets_edited: 1, bullets_removed: 2, entries_removed: 1, entries_moved: 2 }),
    ).toBe("1 bullet edited and 2 left out; 1 entry left out and 2 entries moved");
  });

  it("never calls a version unchanged when only the top or the skills differ", () => {
    expect(describeDiff({ ...same, header_changed: true })).toBe("summary or contact details changed");
    expect(describeDiff({ ...same, skills_moved: true })).toBe("skills reordered");
    expect(describeDiff({ ...same, skills_removed: true })).toBe("skills shortened");
    expect(describeDiff({ ...same, bullets_moved: 1, skills_moved: true, skills_removed: true })).toBe(
      "1 bullet moved; skills reordered and shortened",
    );
  });
});
