import { describe, expect, it } from "vitest";
import { setupRows } from "./setupCheck";

describe("setup check", () => {
  it("says what to install or sign in to, and skips disabled workers", () => {
    const rows = setupRows([
      { id: "freebuff", label: "Freebuff", enabled: true, available: false, reason: "missing binary: freebuff-mcp" },
      { id: "groq", label: "Groq", enabled: true, available: false, reason: "missing credential: groq key", apiOnly: true },
      { id: "claude-sonnet", label: "Claude Sonnet", enabled: true, available: true },
      { id: "alibaba", label: "Alibaba", enabled: false, available: false },
    ], { status: "connected", host: "ha", lastPush: { ok: false, status: 404, reason: null, at: 1 } }, { status: "off", host: null });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.freebuff?.fix).toMatch(/npm install -g freebuff freebuff-mcp/);
    expect(by.groq).toMatchObject({ state: "fix", detail: "No key saved", fix: "Add its key in Providers." });
    expect(by["claude-sonnet"]?.state).toBe("ok");
    expect(by.alibaba).toBeUndefined();
    expect(by.ha).toMatchObject({ state: "fix", detail: "Last push failed (HTTP 404)" });
    expect(by["local-llm"]).toMatchObject({ state: "off" });
  });

  it("offers Sign in only when no account is signed in", () => {
    const rows = setupRows([
      { id: "claude-sonnet", label: "Claude Sonnet", enabled: true, available: true, account: "Claude Max plan" },
      { id: "codex", label: "Codex", enabled: true, available: true },
    ], null, null);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by["claude-sonnet"]).toMatchObject({ detail: "Signed in: Claude Max plan", signIn: false });
    expect(by.codex).toMatchObject({ detail: "Installed", signIn: true });
  });
});
