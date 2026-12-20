import { describe, expect, it } from "vitest";

import { inlineOps, side, tokenize, wordDiff } from "./word-diff";

const join = (ops: { text: string }[]) => ops.map((o) => o.text).join("");

describe("wordDiff", () => {
  it("returns a single same op for identical text", () => {
    expect(wordDiff("a b c", "a b c")).toEqual([{ kind: "same", text: "a b c", before: "a b c" }]);
  });

  it("marks replaced words as a deletion followed by an insertion", () => {
    const ops = wordDiff(
      "cutting nightly batch time from 3h",
      "cutting the nightly batch from 3h",
    );
    expect(ops.filter((o) => o.kind === "del").map((o) => o.text.trim())).toEqual(["time"]);
    expect(ops.filter((o) => o.kind === "ins").map((o) => o.text.trim())).toEqual(["the"]);
  });

  it("reconstructs both sides exactly", () => {
    const before = "Rebuilt the invoice reconciliation pipeline in Python, cutting time.";
    const after = "Rebuilt the reconciliation pipeline in Python and Go, cutting the time.";
    const ops = wordDiff(before, after);
    expect(join(side(ops, "before"))).toBe(before);
    expect(join(side(ops, "after"))).toBe(after);
  });

  it("ignores trailing whitespace differences when matching words", () => {
    expect(wordDiff("end of line", "end of  line").every((o) => o.kind === "same")).toBe(true);
  });

  it("treats trailing punctuation as its own token", () => {
    expect(tokenize("Python services. Comfortable")).toEqual(["Python ", "services", ". ", "Comfortable"]);
    expect(tokenize("1.2M events on Node.js, C++ and on-call")).toEqual([
      "1.2M ", "events ", "on ", "Node.js", ", ", "C++ ", "and ", "on-call",
    ]);
    const ops = wordDiff("data-heavy Python services.", "data-heavy Python services,");
    expect(ops.filter((o) => o.kind !== "same").map((o) => o.text)).toEqual([".", ","]);
  });

  it("handles empty input", () => {
    expect(wordDiff("", "new words")).toEqual([{ kind: "ins", text: "new words" }]);
    expect(tokenize("")).toEqual([]);
  });

  it("restores separating space before a deleted trailing clause in inlineOps", () => {
    const ops = inlineOps(wordDiff("Cut latency by 40% across all services.", "Cut latency by 40%."));
    const combined = ops.map((o) => o.text).join("");
    expect(combined).toContain("40% across");
    expect(combined).not.toContain("40%across");

    const short = inlineOps(wordDiff("foo bar", "foo"));
    expect(short.map((o) => o.text).join("")).toBe("foo bar");
  });
});
