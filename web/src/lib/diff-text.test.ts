import { describe, expect, it } from "vitest";

import type { DiffStats } from "@/lib/api/types";

import { describeDiff } from "./diff-text";

const empty: DiffStats = {
  bullets_unchanged: 10,
  bullets_edited: 0,
  bullets_moved: 0,
  bullets_removed: 0,
  entries_moved: 0,
  entries_removed: 0,
};

describe("describeDiff", () => {
  it("handles missing or unchanged diffs", () => {
    expect(describeDiff(null)).toBe("No diff recorded");
    expect(describeDiff(undefined)).toBe("No diff recorded");
    expect(describeDiff(empty)).toBe("Same as the master");
  });

  it("summarizes bullet changes without repeating the noun", () => {
    expect(describeDiff({ ...empty, bullets_edited: 1 })).toBe("1 bullet edited");
    expect(describeDiff({ ...empty, bullets_edited: 2, bullets_moved: 1, bullets_removed: 3 })).toBe(
      "2 bullets edited, 1 moved and 3 removed",
    );
  });

  it("combines bullet and entry changes", () => {
    expect(
      describeDiff({
        ...empty,
        bullets_edited: 1,
        bullets_removed: 2,
        entries_removed: 1,
        entries_moved: 2,
      }),
    ).toBe("1 bullet edited and 2 removed; 1 entry dropped and 2 entries reordered");
  });
});
