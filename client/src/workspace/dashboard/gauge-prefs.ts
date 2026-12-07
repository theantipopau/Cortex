import type { ApiWorkerCatalogEntry } from "../api";
import { getProviderCatalog } from "./model";

export const GAUGE_OPTIONS = [
  { id: "claude-5h", label: "Claude 5h" },
  { id: "claude-week", label: "Claude week" },
  { id: "antigravity", label: "Antigravity" },
  { id: "codex", label: "Codex" },
  { id: "copilot", label: "Copilot" },
  { id: "groq", label: "Groq" },
  { id: "zai", label: "Z.AI" },
  { id: "alibaba", label: "Alibaba" },
  { id: "freebuff", label: "Freebuff" },
] as const;

/** Built-in gauges, then one per registry provider that is not already listed. */
export function gaugeOptions(catalog: ApiWorkerCatalogEntry[] = getProviderCatalog()): { id: string; label: string }[] {
  const known = new Set<string>(GAUGE_OPTIONS.map((g) => g.id));
  return [...GAUGE_OPTIONS, ...catalog.filter((c) => !known.has(c.id)).map((c) => ({ id: c.id, label: c.label }))];
}

export const DEFAULT_PINNED_GAUGES = ["claude-5h", "claude-week", "freebuff", "antigravity", "codex", "groq"];
export const GAUGE_PREF_KEY = "cortex.gauges.pinned";
export const GAUGE_PREF_EVENT = "cortex:gauges";

/** Invalid, duplicate and unknown ids are removed; an empty result restores the defaults. */
export function sanitizePinnedGauges(value: unknown, catalog: ApiWorkerCatalogEntry[] = getProviderCatalog()): string[] {
  const known = new Set<string>(gaugeOptions(catalog).map((g) => g.id));
  const ids = Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && known.has(id)) : [];
  const unique = [...new Set(ids)];
  return unique.length ? unique : [...DEFAULT_PINNED_GAUGES];
}

export function readPinnedGauges(storage: Pick<Storage, "getItem"> | null | undefined = typeof localStorage === "undefined" ? null : localStorage): string[] {
  try {
    const raw = storage?.getItem(GAUGE_PREF_KEY);
    return raw ? sanitizePinnedGauges(JSON.parse(raw)) : [...DEFAULT_PINNED_GAUGES];
  } catch { return [...DEFAULT_PINNED_GAUGES]; }
}

export function writePinnedGauges(ids: string[], storage: Pick<Storage, "setItem"> | null | undefined = typeof localStorage === "undefined" ? null : localStorage): string[] {
  const next = sanitizePinnedGauges(ids);
  try { storage?.setItem(GAUGE_PREF_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(GAUGE_PREF_EVENT));
  return next;
}

/** Pinned readings lead, in the order the user chose them; unpinned readings follow. */
export function orderGauges<T extends { id: string }>(items: T[], pinned: string[]): T[] {
  const wanted = sanitizePinnedGauges(pinned);
  const rank = new Map(wanted.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
}
