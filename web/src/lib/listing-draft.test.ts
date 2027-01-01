import { describe, expect, it } from "vitest";

import { fillIn } from "./listing-draft";

const empty = { company: "", role: "", description: "" };
const page = { company: "Quayside", role: "Engineer", description: "Python" };

describe("fillIn", () => {
  it("fills what is empty and leaves what you typed", () => {
    const typed = { ...empty, role: "Senior Engineer" };
    const next = fillIn(typed, {}, page);
    expect(next.values).toEqual({ company: "Quayside", role: "Senior Engineer", description: "Python" });
    expect(next.other).toEqual({ role: "Engineer" });
    expect(next.filled).toEqual({ company: "Quayside", description: "Python" });
  });

  it("replaces what an earlier page put there, unless you changed it since", () => {
    const first = fillIn(empty, {}, page);
    const other = { company: "Fernway", role: "Designer", description: null };
    expect(fillIn(first.values, first.filled, other).values).toEqual({
      company: "Fernway",
      role: "Designer",
      description: "Python",
    });
    const edited = { ...first.values, company: "Quayside Payments" };
    const next = fillIn(edited, first.filled, other);
    expect(next.values.company).toBe("Quayside Payments");
    expect(next.other).toEqual({ company: "Fernway" });
  });

  it("has nothing to ask when both say the same", () => {
    expect(fillIn(page, {}, { ...page, role: " Engineer " }).other).toEqual({});
  });
});
