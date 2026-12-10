export interface Candidate {
  stylistId: string;
  startsAt: Date;
}

/**
 * For "anyone" requests: keep one stylist per start time. Candidates arrive
 * sorted by (start, day_load, stylist), so the first one per start is the
 * least-booked stylist that day.
 */
export function onePerStartTime<T extends Candidate>(sorted: T[]): T[] {
  const seen = new Set<number>();
  return sorted.filter((c) => {
    const t = c.startsAt.getTime();
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
}

/**
 * Pick up to n options spread across the span of openings, so the agent can
 * offer "10, 1:30 or 4" instead of "10, 10:15 or 10:30". Splits the span into n
 * equal buckets and takes the earliest opening in each; empty buckets are
 * backfilled with the earliest unused openings.
 */
export function pickSpread<T extends Candidate>(sorted: T[], n: number): T[] {
  if (sorted.length <= n) return sorted;
  const first = sorted[0].startsAt.getTime();
  const span = sorted[sorted.length - 1].startsAt.getTime() - first;
  const chosen = new Set<number>();
  for (let i = 0; i < n; i++) {
    const bucketStart = first + (span * i) / n;
    const idx = sorted.findIndex((c, j) => !chosen.has(j) && c.startsAt.getTime() >= bucketStart);
    if (idx !== -1) chosen.add(idx);
  }
  for (let j = 0; chosen.size < n && j < sorted.length; j++) chosen.add(j);
  return [...chosen].sort((a, b) => a - b).map((j) => sorted[j]);
}
