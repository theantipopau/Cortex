import type { ConnStatus, WorkerInfo } from "./api";

export interface SetupRow { id: string; label: string; state: "ok" | "off" | "fix"; detail: string; fix: string | null; cmd?: string | null; signIn?: boolean }

// The command to copy for a missing CLI.
const CMD: Record<string, string> = {
  "claude-sonnet": "winget install Anthropic.ClaudeCode",
  "claude-haiku": "winget install Anthropic.ClaudeCode",
  codex: "npm install -g @openai/codex",
  copilot: "npm install -g @github/copilot",
  freebuff: "npm install -g freebuff freebuff-mcp",
};
// Workers whose own terminal pane signs in on first run.
const SIGN_IN = new Set(["claude-sonnet", "claude-haiku", "codex", "copilot", "freebuff", "antigravity"]);

// How a new user gets each worker running. Shown only when a worker is missing or failed to sign in.
const HOW: Record<string, string> = {
  "claude-sonnet": "Install Claude Code (winget install Anthropic.ClaudeCode), run claude once and sign in.",
  "claude-haiku": "Install Claude Code (winget install Anthropic.ClaudeCode), run claude once and sign in.",
  codex: "Install the Codex CLI (npm install -g @openai/codex), then run codex login.",
  antigravity: "Install Google Antigravity (agy) and sign in once.",
  copilot: "Install the GitHub Copilot CLI (npm install -g @github/copilot), run copilot and use /login.",
  freebuff: "npm install -g freebuff freebuff-mcp, then run freebuff once in a terminal to sign in.",
  "local-llm": "Start llama-server (llama.cpp) on 127.0.0.1:8080, or set its URL in Providers.",
};

/** One row per enabled worker plus Home Assistant and the local model: what works, and what to do when it does not. */
export function setupRows(workers: WorkerInfo[], ha: ConnStatus | null, llm: ConnStatus | null): SetupRow[] {
  const rows: SetupRow[] = workers.filter((w) => w.enabled).map((w) => {
    if (w.authFailed) return { id: w.id, label: w.label, state: "fix", detail: /^signed out/.test(w.reason ?? "") ? "Signed out" : "Sign-in or key was refused", fix: w.apiOnly ? "Enter a new key in Providers." : "Open its terminal and sign in again.", signIn: !w.apiOnly && SIGN_IN.has(w.id) };
    if (w.available === false) {
      const missingKey = /missing credential/.test(w.reason ?? "");
      return { id: w.id, label: w.label, state: "fix", detail: missingKey ? "No key saved" : /missing binary/.test(w.reason ?? "") ? "Not installed" : w.reason || "Not found on this PC", fix: missingKey || w.apiOnly ? "Add its key in Providers." : HOW[w.id] ?? null, cmd: missingKey || w.apiOnly ? null : CMD[w.id] ?? null };
    }
    return { id: w.id, label: w.label, state: "ok", detail: w.apiOnly ? "Key saved" : "Installed", fix: null, signIn: SIGN_IN.has(w.id) };
  });
  const hs = ha?.status ?? "not-configured";
  const push = ha?.lastPush;
  rows.push(hs === "connected"
    ? { id: "ha", label: "Home Assistant", state: push && !push.ok ? "fix" : "ok", detail: push && !push.ok ? `Last push failed (${push.reason ?? `HTTP ${push.status}`})` : "Connected", fix: push && !push.ok ? "Pick the phone's notify service in Connections and press Send test." : null }
    : hs === "not-configured"
      ? { id: "ha", label: "Home Assistant", state: "off", detail: "Not set up (optional)", fix: null }
      : { id: "ha", label: "Home Assistant", state: "fix", detail: hs === "unauthorized" ? "Token refused" : "Not reachable", fix: hs === "unauthorized" ? "Make a new long-lived token in Home Assistant (Profile, Security) and save it in Connections." : "Check the URL in Connections and that Home Assistant is running." });
  const ls = llm?.status ?? "off";
  if (!rows.some((r) => r.id === "local-llm")) rows.push({ id: "local-llm", label: "Local LLM", state: ls === "connected" ? "ok" : "off", detail: ls === "connected" ? "Connected" : "Not running (optional)", fix: ls === "connected" ? null : HOW["local-llm"] ?? null });
  return rows;
}
