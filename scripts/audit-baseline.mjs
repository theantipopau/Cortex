// 3.1.5 GUI polish: the render audit fails only when a count rises above the committed baseline.
/** One line per key whose count is above its baseline; a key missing from the baseline counts as 0. */
export function compareToBaseline(counts, baseline) {
  return Object.entries(counts)
    .filter(([k, n]) => n > (baseline[k] || 0))
    .map(([k, n]) => `${k}: ${n} (baseline ${baseline[k] || 0})`);
}
