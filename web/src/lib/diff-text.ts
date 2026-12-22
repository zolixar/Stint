import type { DiffStats, ResumeDiff } from "@/lib/api/types";
import { listJoin, plural } from "@/lib/format";

export const SAME_AS_MASTER = "Same as the master";

/** "1 bullet edited, 1 moved and 2 removed; 1 entry dropped" or "Same as the master". */
export function describeDiff(stats: DiffStats | null | undefined, diff?: ResumeDiff | null): string {
  if (!stats) return "No diff recorded";
  const parts: string[] = [];

  const bullets = (
    [
      [stats.bullets_edited, "edited"],
      [stats.bullets_moved, "moved"],
      [stats.bullets_removed, "removed"],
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
  if (stats.entries_removed) entries.push(`${plural(stats.entries_removed, "entry", "entries")} dropped`);
  if (stats.entries_moved) entries.push(`${plural(stats.entries_moved, "entry", "entries")} reordered`);
  if (entries.length) parts.push(listJoin(entries));

  if (diff) {
    const extras: string[] = [];
    const headerChanged =
      diff.basics.some((f) => f.status !== "unchanged") ||
      diff.profiles.some((p) => p.status === "removed" || p.moved);
    if (headerChanged) extras.push("header updated");
    const itemsChanged = diff.entries.some(
      (e) => e.status === "kept" && e.items.some((i) => i.status === "removed" || i.moved),
    );
    if (itemsChanged) extras.push("skills or tags adjusted");
    if (extras.length) parts.push(listJoin(extras));
  }

  return parts.length ? parts.join("; ") : SAME_AS_MASTER;
}
