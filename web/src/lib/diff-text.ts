import type { DiffStats } from "@/lib/api/types";
import { listJoin, plural } from "@/lib/format";

export const SAME_AS_MASTER = "Same as your full resume";

/** Only what moves or is left out, without any wording: "1 bullet moved and 2 left out". */
export function describeOrder(stats: DiffStats): string {
  const text = describeDiff({ ...stats, bullets_edited: 0, header_changed: false });
  return text === SAME_AS_MASTER ? "nothing moves or is left out" : text;
}

/** "1 bullet edited, 1 moved and 2 left out; skills reordered" or "Same as your full resume". */
export function describeDiff(stats: DiffStats | null | undefined): string {
  if (!stats) return "The changes weren't recorded";
  const parts: string[] = [];

  const bullets = (
    [
      [stats.bullets_edited, "edited"],
      [stats.bullets_moved, "moved"],
      [stats.bullets_removed, "left out"],
    ] as const
  ).filter(([n]) => n > 0);
  if (bullets.length) {
    const [[firstCount, firstVerb], ...rest] = bullets;
    parts.push(
      listJoin([
        `${plural(firstCount, "bullet")} ${firstVerb}`,
        ...rest.map(([n, verb]) => `${n} ${verb}`),
      ]),
    );
  }

  const entries: string[] = [];
  if (stats.entries_removed) entries.push(`${plural(stats.entries_removed, "entry", "entries")} left out`);
  if (stats.entries_moved) entries.push(`${plural(stats.entries_moved, "entry", "entries")} moved`);
  if (entries.length) parts.push(listJoin(entries));

  if (stats.header_changed) parts.push("summary or contact details changed");
  const skills = [stats.skills_moved && "reordered", stats.skills_removed && "shortened"].filter(
    (s): s is "reordered" | "shortened" => Boolean(s),
  );
  if (skills.length) parts.push(`skills ${listJoin(skills)}`);

  return parts.length ? parts.join("; ") : SAME_AS_MASTER;
}
