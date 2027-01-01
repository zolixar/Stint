import { describe, expect, it } from "vitest";

import type { Application } from "@/lib/api/types";

import { needsAttention } from "./attention";

const now = new Date("2026-06-15T12:00:00");
const job = (id: number, more: Partial<Application> = {}) =>
  ({ id, status: "Applied", next_follow_up_at: null, ghost: { level: "none", reasons: [] }, ...more }) as Application;
const stale = { level: "watch", days_listed: 53, reasons: ["listed for 53 days", "reposted 3 times"] } satisfies Application["ghost"];

describe("needsAttention", () => {
  it("puts the longest overdue first and a job with two reasons in one row", () => {
    const needs = needsAttention(
      [
        job(1, { ghost: stale }),
        job(2, { next_follow_up_at: "2026-06-16T09:00:00" }),
        job(3, { next_follow_up_at: "2026-06-12T09:00:00", ghost: stale }),
        job(4, { next_follow_up_at: "2026-06-15T09:00:00" }),
        job(5, { next_follow_up_at: "2026-06-10T09:00:00" }),
      ],
      now,
    );
    expect(needs.map((n) => n.application.id)).toEqual([5, 3, 4, 2, 1]);
    expect(needs.map((n) => n.due?.label)).toEqual(["5 days overdue", "3 days overdue", "Today", "Tomorrow", undefined]);
    expect(needs[1]).toMatchObject({ due: { date: "Jun 12", late: true }, listing: "listed for 53 days · reposted 3 times" });
  });

  it("leaves out what is closed, later, or fine", () => {
    expect(
      needsAttention(
        [
          job(1, { status: "Rejected", next_follow_up_at: "2026-06-01T09:00:00", ghost: stale }),
          job(2, { next_follow_up_at: "2026-06-17T09:00:00" }),
          job(3),
        ],
        now,
      ),
    ).toEqual([]);
  });
});
