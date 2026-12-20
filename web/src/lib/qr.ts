/** Scanners need this many blank modules around a QR code. */
const QUIET_ZONE = 4;

/** One SVG path for rows of "0" and "1", with horizontal runs merged. */
export function qrPath(rows: string[]): { size: number; d: string } {
  const d = rows
    .flatMap((row, y) =>
      [...row.matchAll(/1+/g)].map(
        (run) => `M${run.index + QUIET_ZONE} ${y + QUIET_ZONE}h${run[0].length}v1h-${run[0].length}z`,
      ),
    )
    .join("");
  return { size: rows.length + QUIET_ZONE * 2, d };
}
