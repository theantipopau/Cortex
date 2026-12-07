/**
 * @file types.ts
 * @description Snapshot contract for the overlay UI; mirrors server/collectors/*.js JSDoc.
 */

export type Health = "ok" | "degraded" | "no-data";

export interface Snapshot {
  source: string;
  health: Health;
  at: number;
  data: unknown;
  /** A failed refresh while the previous usable reading was preserved. */
  probe?: { at: number; health: Health; reason: string };
}

export interface ClaudeSession {
  id: string;
  project: string;
  model: string;
  tokens: number;
  lastActivity: number;
  subagents: number;
  skills: string[];
}
export interface ClaudeLogsData {
  sessions: ClaudeSession[];
}

export interface UsageWindow {
  label: string;
  percentUsed: number | null;
  used?: number;
  limit?: number;
  unit?: string;
  resetsAt: string | null;
  note?: string;
  /** Freebuff footer model, when shown */
  model?: string;
  resetText?: string;
}
export interface ClaudeUsageData {
  windows: UsageWindow[];
  /** ISO capture time, set by pane-scraped sources (antigravity-usage, freebuff-usage). */
  capturedAt?: string;
}

export interface AntigravitySession {
  id: string;
  project: string;
  title: string;
  /** ISO string or null from the collector. */
  lastActivity: string | null;
  stepCount: number;
  status: string;
  agent: string;
}
export interface AntigravityData {
  conversationsToday: number;
  sessions: AntigravitySession[];
}

/** Normalised row used by the panels across sources. */
export interface Row {
  id: string;
  source: "claude-logs" | "antigravity";
  project: string;
  label: string;
  lastActivity: number;
  subagents: number;
  skills: string[];
}
