import { CLOSED_STATUSES, type Application } from "@/lib/api/types";
import { dayDelta, formatDate, plural } from "@/lib/format";

export type Need = {
  application: Application;
  /** "3 days overdue", with the day it was due. Null when only the listing is the matter. */
  due: { label: string; date: string; late: boolean } | null;
  /** What is odd about the listing, as facts: how long it's up, how often it was reposted. */
  listing: string | null;
};

/** Open applications to look at today, each once: the longest overdue first, then old listings. */
export function needsAttention(applications: Application[], now = new Date()): Need[] {
  const days = (a: Application) => (a.next_follow_up_at ? dayDelta(a.next_follow_up_at, now) : Infinity);
  return applications
    .filter((a) => !CLOSED_STATUSES.has(a.status) && (days(a) <= 1 || a.ghost.level !== "none"))
    .sort((a, b) => Math.min(days(a), 2) - Math.min(days(b), 2))
    .map((a) => {
      const d = days(a);
      return {
        application: a,
        due:
          d <= 1
            ? {
                label: d < 0 ? `${plural(-d, "day")} overdue` : d === 0 ? "Today" : "Tomorrow",
                date: formatDate(a.next_follow_up_at, now),
                late: d < 0,
              }
            : null,
        listing: a.ghost.level === "none" ? null : a.ghost.reasons.join(" · "),
      };
    });
}
