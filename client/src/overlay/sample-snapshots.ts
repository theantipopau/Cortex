/**
 * @file sample-snapshots.ts
 * @description INVENTED demo data for the overlay. Never reads real user data.
 */
import type { Snapshot } from "./types";

const MIN = 60_000;

export function makeSampleSnapshots(now: number): Record<string, Snapshot> {
  const snap = (source: string, data: unknown): Snapshot => ({ source, health: "ok", at: now, data });
  return {
    "claude-logs": snap("claude-logs", {
      sessions: [
        { id: "c1", project: "harbor-lights", model: "claude-opus-4", tokens: 182000, lastActivity: now - 20_000, subagents: 3, skills: ["tdd", "code-review"] },
        { id: "c2", project: "tidepool-api", model: "claude-sonnet-4", tokens: 64000, lastActivity: now - 3 * MIN, subagents: 0, skills: ["tdd"] },
        { id: "c3", project: "harbor-lights", model: "claude-haiku-4", tokens: 9000, lastActivity: now - 25 * MIN, subagents: 1, skills: ["debugging"] },
        { id: "c4", project: "lantern-docs", model: "claude-sonnet-4", tokens: 31000, lastActivity: now - 2 * 3600_000, subagents: 0, skills: [] },
      ],
    }),
    "claude-usage": snap("claude-usage", {
      windows: [
        { label: "Weekly · all models", percentUsed: 62, resetsAt: new Date(now + 2 * 86400_000 + 3 * 3600_000).toISOString() },
        { label: "5-hour limit", percentUsed: 91, resetsAt: new Date(now + 47 * MIN).toISOString() },
      ],
    }),
    antigravity: snap("antigravity", {
      conversationsToday: 7,
      sessions: [
        { id: "a1", project: "tidepool-api", title: "Refactor retry loop", lastActivity: new Date(now - 90_000).toISOString(), stepCount: 24, status: "running", agent: "gemini-3-pro" },
        { id: "a2", project: "lantern-docs", title: "Draft changelog", lastActivity: new Date(now - 40 * MIN).toISOString(), stepCount: 9, status: "idle", agent: "gemini-3-flash" },
      ],
    }),
    // freebuff intentionally absent until Task 6.
  };
}
