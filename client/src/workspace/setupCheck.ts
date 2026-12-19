import type { ConnStatus, CortexEngine, WorkerInfo } from "./api";

export interface SetupRow { id: string; label: string; state: "ok" | "off" | "fix"; detail: string; fix: string | null; cmd?: string | null; cmdLabel?: string; signIn?: boolean }

// The command to copy for a missing CLI.
const CMD: Record<string, string> = {
  "claude-sonnet": "winget install Anthropic.ClaudeCode",
  "claude-haiku": "winget install Anthropic.ClaudeCode",
  codex: "npm install -g @openai/codex",
  copilot: "npm install -g @github/copilot",
  freebuff: "npm install -g freebuff freebuff-mcp",
};
// The CLI's own sign-in. Cortex never sees the login: it happens between the CLI and the provider's page.
const LOGIN: Record<string, string> = { "claude-sonnet": "claude auth login", "claude-haiku": "claude auth login", codex: "codex login" };
/** The command that gets a missing or signed-out CLI worker going, or null. */
export const fixCommand = (w: WorkerInfo): string | null => {
  if (w.apiOnly) return null;
  if (w.authFailed) return LOGIN[w.id] ?? null;
  return w.available === false && !/missing credential/.test(w.reason ?? "") ? CMD[w.id] ?? null : null;
};

/** Fable can cost extra, so ask first unless the signed-in plan is known to include it. */
export const confirmEngine = (next: CortexEngine, account?: string): boolean => next !== "claude-fable" || /^Claude (Max|Ultra) plan$/.test(account ?? "")
  || window.confirm(`Run Cortex on Claude Fable?\n\nFable uses your allowance faster than Opus. Max and Ultra plans include it for up to half of the weekly limit. On Pro and standard Team seats, or with an API key, every message is charged on top of your plan.${account ? `\n\nSigned in with: ${account}.` : ""}`);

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
    if (w.authFailed) return { id: w.id, label: w.label, state: "fix", detail: /^signed out/.test(w.reason ?? "") ? "Signed out" : "Sign-in or key was refused", fix: w.apiOnly ? "Enter a new key in Providers." : "Open its terminal and sign in again.", cmd: fixCommand(w), cmdLabel: "Copy sign-in command", signIn: !w.apiOnly && SIGN_IN.has(w.id) };
    if (w.available === false) {
      const missingKey = /missing credential/.test(w.reason ?? "");
      return { id: w.id, label: w.label, state: "fix", detail: missingKey ? "No key saved" : /missing binary/.test(w.reason ?? "") ? "Not installed" : w.reason || "Not found on this PC", fix: missingKey || w.apiOnly ? "Add its key in Providers." : HOW[w.id] ?? null, cmd: fixCommand(w) };
    }
    return { id: w.id, label: w.label, state: "ok", detail: w.apiOnly ? "Key saved" : w.account ? `Signed in: ${w.account}` : "Installed", fix: null, signIn: SIGN_IN.has(w.id) && !w.account };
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
