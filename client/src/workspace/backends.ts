/** Which backends can use an inventory item. Mirrors how Cortex hands skills and MCP servers to each one. */
export type BackendId = "engine" | "sonnet" | "haiku" | "freebuff" | "copilot" | "codex";
export interface Backend { id: BackendId; label: string; state: "yes" | "no" | "no key"; why: string }
export interface InvItem { tool: string; name: string; kind?: string; scope?: string }

const LABELS: Record<BackendId, string> = { engine: "Engine", sonnet: "Sonnet", haiku: "Haiku", freebuff: "Freebuff", copilot: "Copilot", codex: "Codex" };
const ORDER: BackendId[] = ["engine", "sonnet", "haiku", "freebuff", "copilot", "codex"];

function table(yes: Partial<Record<BackendId, [Backend["state"], string]>>, noWhy: string): Backend[] {
  return ORDER.map((id) => {
    const y = yes[id];
    return { id, label: LABELS[id], state: y ? y[0] : "no", why: y ? y[1] : noWhy };
  });
}

/** `keyed`: the MCP server needs a stored key, which can't share a job with the shell power. */
export function backendsFor(item: InvItem, keyed: boolean): Backend[] {
  if (item.tool === "claude" && !item.kind) {
    return table({ engine: ["yes", "reads ~/.claude/skills"], sonnet: ["yes", "Claude workers read ~/.claude/skills"], haiku: ["yes", "Claude workers read ~/.claude/skills"] },
      "Cortex passes this backend no Claude skills");
  }
  if (item.tool === "claude" && item.kind === "mcp" && item.scope === "project") {
    const w = keyed ? "as mcp:" + item.name + " (not with shell: the key would reach shell commands)" : "as mcp:" + item.name;
    return table({ sonnet: ["yes", w], haiku: ["yes", w] }, "Cortex passes this backend no project MCP servers")
      .map((b) => (b.id === "engine" ? { ...b, why: "the engine pane loads only the Cortex MCP server" } : b));
  }
  if (item.tool === "freebuff") {
    return table({ freebuff: ["yes", item.kind === "mcp" ? "approved in Freebuff" : "a Freebuff account skill"] }, "Freebuff-only item");
  }
  return [];
}
