export type ListingValues = { company: string; role: string; description: string };
export type Filled = Partial<Record<keyof ListingValues, string>>;

/**
 * Puts what a page says into the form. Only into fields that are empty, or that still hold what an
 * earlier page put there: something you typed never changes by itself. Where the page says something
 * else than you wrote, that comes back separately.
 */
export function fillIn(
  values: ListingValues,
  filled: Filled,
  found: { company: string | null; role: string | null; description: string | null },
): { values: ListingValues; filled: Filled; other: Filled } {
  const next = { values: { ...values }, filled: { ...filled }, other: {} as Filled };
  for (const key of ["company", "role", "description"] as const) {
    const said = found[key]?.trim();
    const mine = values[key];
    if (!said || said === mine.trim()) continue;
    if (!mine.trim() || mine === filled[key]) {
      next.values[key] = said;
      next.filled[key] = said;
    } else {
      next.other[key] = said;
    }
  }
  return next;
}
