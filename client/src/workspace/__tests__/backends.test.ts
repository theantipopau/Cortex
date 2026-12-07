import { describe, it, expect } from "vitest";
import { backendsFor } from "../backends";

const yes = (r: ReturnType<typeof backendsFor>) => r.filter((b) => b.state === "yes").map((b) => b.id);
const state = (r: ReturnType<typeof backendsFor>, id: string) => r.find((b) => b.id === id)?.state;

describe("backendsFor", () => {
  it("claude skill: engine, sonnet and haiku", () => {
    const r = backendsFor({ tool: "claude", name: "pdf" }, false);
    expect(yes(r)).toEqual(["engine", "sonnet", "haiku"]);
    expect(state(r, "copilot")).toBe("no");
    expect(state(r, "codex")).toBe("no");
    expect(state(r, "freebuff")).toBe("no");
  });
  it("keyless project mcp: sonnet and haiku; the engine pane loads only the Cortex server", () => {
    const r = backendsFor({ tool: "claude", name: "fetch", kind: "mcp", scope: "project" }, false);
    expect(yes(r)).toEqual(["sonnet", "haiku"]);
    expect(r.find((b) => b.id === "engine")!.why).toMatch(/only the Cortex MCP server/);
  });
  it("keyed project mcp: workers not with shell", () => {
    const r = backendsFor({ tool: "claude", name: "github", kind: "mcp", scope: "project" }, true);
    expect(state(r, "engine")).toBe("no");
    expect(yes(r)).toEqual(["sonnet", "haiku"]);
    expect(r.find((b) => b.id === "sonnet")!.why).toMatch(/not with shell/);
  });
  it("freebuff connector: freebuff only", () => {
    const r = backendsFor({ tool: "freebuff", name: "notion", kind: "mcp" }, false);
    expect(yes(r)).toEqual(["freebuff"]);
    expect(r.find((b) => b.id === "freebuff")!.why).toMatch(/approved in Freebuff/);
  });
  it("items outside the table get no badges", () => {
    expect(backendsFor({ tool: "antigravity", name: "srv", kind: "mcp" }, false)).toEqual([]);
    expect(backendsFor({ tool: "claude", name: "plug@m", kind: "plugin" }, false)).toEqual([]);
  });
});
