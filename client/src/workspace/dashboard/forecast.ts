// Quota forecast: when a meter reaches 100% used at the recent rate. Built
// from readings the renderer has seen this session (quota history is not
// persisted), so it is an estimate and is always labelled as one.

export type Sample = { at: number; used: number };
const WINDOW_MS = 6 * 3_600_000;
const MIN_SPAN_MS = 20 * 60_000; // under 20 minutes of data the slope is noise
const MAX_SAMPLES = 200;

/** Add a reading; a drop in usage (a reset) starts a fresh series. */
export function addSample(list: Sample[], s: Sample): Sample[] {
  const last = list[list.length - 1];
  if (last && s.used < last.used - 0.5) return [s];
  if (last && last.used === s.used && s.at - last.at < 60_000) return list;
  return [...list, s].filter((x) => s.at - x.at <= WINDOW_MS).slice(-MAX_SAMPLES);
}

/** Time (ms epoch) the meter reaches 100% at the least-squares rate, or null when flat, falling or too little data. */
export function forecastFull(list: Sample[]): number | null {
  if (list.length < 3) return null;
  const span = list[list.length - 1]!.at - list[0]!.at;
  if (span < MIN_SPAN_MS) return null;
  const n = list.length;
  const mx = list.reduce((a, s) => a + s.at, 0) / n;
  const my = list.reduce((a, s) => a + s.used, 0) / n;
  let num = 0; let den = 0;
  for (const s of list) { num += (s.at - mx) * (s.used - my); den += (s.at - mx) ** 2; }
  const slope = den ? num / den : 0; // percent per ms
  if (slope <= 0) return null;
  const last = list[n - 1]!;
  if (last.used >= 100) return last.at;
  return last.at + (100 - last.used) / slope;
}

/** "empty Thu 3:00 PM (estimate)" or null. Not shown when the meter resets first. */
export function forecastText(list: Sample[], resetsAt: number | null = null): string | null {
  const t = forecastFull(list);
  if (t === null) return null;
  if (resetsAt !== null && t >= resetsAt) return null;
  const d = new Date(t);
  return `at this rate: full ${d.toLocaleDateString([], { weekday: "short" })} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} (estimate)`;
}
