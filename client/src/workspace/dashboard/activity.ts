/** Jobs started per local hour over the last 7 days: rows oldest day first, 24 columns (29 Nov). */
export function activityGrid(jobs: { startedAt: number }[], now: number): { day: number; counts: number[] }[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const rows = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (6 - i));
    return { day: d.getTime(), counts: Array<number>(24).fill(0) };
  });
  for (const j of jobs) {
    if (!Number.isFinite(j.startedAt) || j.startedAt > now) continue;
    const d = new Date(j.startedAt);
    const start = new Date(d);
    start.setHours(0, 0, 0, 0);
    const row = rows.find((r) => r.day === start.getTime());
    if (row) row.counts[d.getHours()]! += 1;
  }
  return rows;
}
