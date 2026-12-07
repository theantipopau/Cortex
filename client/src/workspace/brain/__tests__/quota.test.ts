import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../../overlay/types";
import { brainQuota } from "../quota";

const snap = (source: string, data: unknown): Snapshot => ({ source, health: "ok", at: 0, data });

describe("brainQuota", () => {
  it("uses the Claude week window, the highest window elsewhere, and leaves absent sources out", () => {
    const q = brainQuota({
      "claude-pane-usage": snap("claude-pane-usage", { windows: [
        { label: "Claude · week", percentUsed: 64, resetsAt: null },
        { label: "Claude · session", percentUsed: 92, resetsAt: null },
      ] }),
      "codex-usage": snap("codex-usage", { windows: [
        { label: "Codex · week", percentUsed: 40, resetsAt: null },
        { label: "Codex · day", percentUsed: 12, resetsAt: null },
      ] }),
      "antigravity-usage": snap("antigravity-usage", { windows: [
        { label: "Gemini · week", percentUsed: 81, resetsAt: null },
      ] }),
      "groq-usage": snap("groq-usage", { windows: [
        { label: "Requests", percentUsed: 23, resetsAt: null },
        { label: "Tokens", percentUsed: 9, resetsAt: null },
      ] }),
      "freebuff-usage": snap("freebuff-usage", { windows: [
        { label: "Freebuff · session", used: 155, limit: 200, resetsAt: null },
      ] }),
    });

    expect(q).toEqual({ "claude-sonnet": 64, "claude-haiku": 64, codex: 40, antigravity: 81, groq: 23, freebuff: 77.5 });
  });
});
