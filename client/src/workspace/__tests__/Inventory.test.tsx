import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Snapshot } from "../../overlay/types";
import { SkillsTab, PluginsTab, MemoryTab } from "../Inventory";

const inv = (over: Record<string, unknown> = {}): Snapshot => ({
  source: "inventory", health: "ok", at: 1,
  data: {
    skills: [
      { tool: "claude", name: "sk-a", description: "Does A" },
      { tool: "claude", name: "sk-b" },
      { tool: "freebuff", name: "fb-one" },
      { tool: "antigravity", name: "ag-one" },
    ],
    plugins: [
      { tool: "claude", name: "plug@m", kind: "plugin" },
      { tool: "antigravity", name: "srv", kind: "mcp" },
    ],
    memory: { project: "Proj", files: [{ name: "MEMORY.md", bytes: 12 }, { name: "n.md", bytes: 2048 }] },
    missing: [],
    ...over,
  },
});

describe("SkillsTab", () => {
  it("groups by tool with badges and filters with the search box", async () => {
    render(<SkillsTab snap={inv()} used={new Set()} />);
    for (const t of ["Claude", "Freebuff", "Antigravity"]) expect(screen.getByRole("group", { name: t })).toBeTruthy();
    expect(screen.getByText("Does A")).toBeTruthy();
    await userEvent.type(screen.getByRole("searchbox", { name: /search/i }), "fb-");
    expect(screen.queryByText("sk-a")).toBeNull();
    expect(screen.getByText("fb-one")).toBeTruthy();
  });
  it("marks recently used claude skills with a used pill", () => {
    render(<SkillsTab snap={inv()} used={new Set(["sk-b", "ag-one"])} />);
    const row = screen.getByText("sk-b").closest("li")!;
    expect(within(row).getByText("used")).toBeTruthy();
    expect(within(screen.getByText("sk-a").closest("li")!).queryByText("used")).toBeNull();
    expect(within(screen.getByText("ag-one").closest("li")!).queryByText("used")).toBeNull(); // claude only
  });
  it("shows Not found for missing tools", () => {
    render(<SkillsTab snap={inv({ skills: [{ tool: "claude", name: "sk-a" }], missing: ["freebuff", "antigravity"] })} used={new Set()} />);
    expect(within(screen.getByRole("group", { name: "Freebuff" })).getByText("Not found")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Antigravity" })).getByText("Not found")).toBeTruthy();
  });
  it("lists other tools' skills (~/.agents, Codex, Copilot) in their own group; Plugins has no such group", () => {
    render(<SkillsTab snap={inv({ skills: [{ tool: "shared", name: "sh-one" }] })} used={new Set()} />);
    expect(within(screen.getByRole("group", { name: "Other tools" })).getByText("sh-one")).toBeTruthy();
    expect(screen.getByText(/hand any skill listed here to any worker/)).toBeTruthy();
    render(<PluginsTab snap={inv()} />);
    expect(screen.getAllByRole("group", { name: "Other tools" })).toHaveLength(1);
  });
  it("shows no data without a snapshot", () => {
    render(<SkillsTab snap={undefined} used={new Set()} />);
    expect(screen.getByText(/no data/i)).toBeTruthy();
  });
});

describe("PluginsTab", () => {
  it("lists claude plugins and antigravity mcp servers with badges", () => {
    render(<PluginsTab snap={inv()} />);
    expect(within(screen.getByRole("group", { name: "Claude" })).getByText("plug@m")).toBeTruthy();
    const li = screen.getByText("srv").closest("li")!;
    expect(within(li).getByText("mcp")).toBeTruthy();
  });
  it("shows Not found for missing tools", () => {
    render(<PluginsTab snap={inv({ plugins: [], missing: ["claude"] })} />);
    expect(within(screen.getByRole("group", { name: "Claude" })).getByText("Not found")).toBeTruthy();
  });
});

describe("MemoryTab", () => {
  it("lists files and shows the clicked file's text read-only", async () => {
    const read = vi.fn(async (n: string) => ({ text: `body of ${n}`, truncated: false }));
    render(<MemoryTab snap={inv()} read={read} />);
    await userEvent.click(screen.getByRole("button", { name: /n\.md/ }));
    expect(read).toHaveBeenCalledWith("n.md");
    const pre = await screen.findByText("body of n.md");
    expect(pre.tagName).toBe("PRE");
  });
  it("notes truncation", async () => {
    render(<MemoryTab snap={inv()} read={async () => ({ text: "abc", truncated: true })} />);
    await userEvent.click(screen.getByRole("button", { name: /MEMORY\.md/ }));
    expect(await screen.findByText(/truncated/i)).toBeTruthy();
  });
  it("says so when the project has no memory", () => {
    render(<MemoryTab snap={inv({ memory: { project: "Proj", files: [] } })} read={async () => null} />);
    expect(screen.getByText("No memory for this project")).toBeTruthy();
  });
  it("shows Not found when claude is missing", () => {
    render(<MemoryTab snap={inv({ missing: ["claude"] })} read={async () => null} />);
    expect(screen.getByText("Not found")).toBeTruthy();
  });
});

describe("MemoryTab stale reads", () => {
  it("ignores a slow read that resolves after a project switch", async () => {
    let release!: (v: { text: string; truncated: boolean }) => void;
    const read = vi.fn(() => new Promise<{ text: string; truncated: boolean }>((r) => { release = r; }));
    const { rerender } = render(<MemoryTab snap={inv()} read={read} />);
    await userEvent.click(screen.getByRole("button", { name: /n\.md/ }));
    rerender(<MemoryTab snap={inv({ memory: { project: "Other", files: [{ name: "n.md", bytes: 3 }] } })} read={read} />);
    release({ text: "STALE BODY", truncated: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("STALE BODY")).toBeNull();
  });
});

describe("install flow", () => {
  const GH = JSON.stringify({ mcpServers: { github: { command: "npx", env: { GITHUB_TOKEN: "ghp_x", GITHUB_HOST: "ghe.example.com" } } } });
  const mkApi = (over: Record<string, unknown> = {}) => ({
    inventoryPickSkill: vi.fn(async () => ({ name: "picked" })),
    inventoryAddSkillUrl: vi.fn(async () => ({ name: "gitskill" })),
    inventoryRemoveSkill: vi.fn(async (n: string) => ({ name: n })),
    inventoryAddMcp: vi.fn(async () => ({ name: "github", vars: ["GITHUB_TOKEN"] })),
    inventoryRemoveMcp: vi.fn(async (n: string) => ({ name: n })),
    inventorySetMcpKey: vi.fn(async () => ({ ok: true as const })),
    inventoryInstalled: vi.fn(async () => ({ skills: ["mine"], mcp: [{ name: "jira", vars: { JIRA_TOKEN: false }, stale: false }], project: true })),
    ...over,
  });
  const snap = () => inv({
    skills: [{ tool: "claude", name: "mine", cortex: true }, { tool: "claude", name: "hand" }],
    plugins: [{ tool: "claude", name: "jira", kind: "mcp", scope: "project", cortex: true }, { tool: "claude", name: "byhand", kind: "mcp", scope: "project" }],
  });

  it("adds a skill from a git URL and shows status", async () => {
    const api = mkApi();
    render(<SkillsTab snap={snap()} used={new Set()} api={api} />);
    await userEvent.click(screen.getByRole("button", { name: /add skill/i }));
    await userEvent.click(screen.getByRole("button", { name: /git url/i }));
    await userEvent.type(screen.getByRole("textbox", { name: /git url/i }), "https://github.com/x/y");
    await userEvent.click(screen.getByRole("button", { name: /^add$/i }));
    expect(api.inventoryAddSkillUrl).toHaveBeenCalledWith("https://github.com/x/y");
    expect((await screen.findByRole("status")).textContent).toMatch(/Added "gitskill"/);
  });

  it("folder option asks main to pick a folder", async () => {
    const api = mkApi();
    render(<SkillsTab snap={snap()} used={new Set()} api={api} />);
    await userEvent.click(screen.getByRole("button", { name: /add skill/i }));
    await userEvent.click(screen.getByRole("button", { name: /folder/i }));
    expect(api.inventoryPickSkill).toHaveBeenCalledWith("folder");
  });

  it("shows Remove only on cortex rows and confirms first", async () => {
    const api = mkApi();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SkillsTab snap={snap()} used={new Set()} api={api} />);
    expect(within(screen.getByText("hand").closest("li")!).queryByRole("button", { name: /remove/i })).toBeNull();
    await userEvent.click(within(screen.getByText("mine").closest("li")!).getByRole("button", { name: /remove/i }));
    expect(confirm).toHaveBeenCalledWith("Remove mine?");
    expect(api.inventoryRemoveSkill).toHaveBeenCalledWith("mine");
    confirm.mockRestore();
  });

  it("paste form lists env entries, pre-ticks the token and sends secrets and keys", async () => {
    const api = mkApi();
    render(<PluginsTab snap={snap()} api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: /add mcp server/i }));
    await userEvent.click(screen.getByRole("textbox", { name: /server json/i }));
    await userEvent.paste(GH);
    const tok = screen.getByRole("checkbox", { name: /GITHUB_TOKEN/ }) as HTMLInputElement;
    const host = screen.getByRole("checkbox", { name: /GITHUB_HOST/ }) as HTMLInputElement;
    expect(tok.checked).toBe(true);
    expect(host.checked).toBe(false);
    const pw = screen.getByLabelText(/GITHUB_TOKEN value/i) as HTMLInputElement;
    expect(pw.type).toBe("password");
    await userEvent.type(pw, "ghp_typed");
    await userEvent.click(screen.getByRole("button", { name: /^add$/i }));
    expect(api.inventoryAddMcp).toHaveBeenCalledWith({ snippet: GH, name: undefined, secrets: ["GITHUB_TOKEN"], keys: { GITHUB_TOKEN: "ghp_typed" } });
    expect((await screen.findByRole("status")).textContent).toMatch(/Added "github"/);
  });

  it("Add MCP is disabled without a project", async () => {
    const api = mkApi({ inventoryInstalled: vi.fn(async () => ({ skills: [], mcp: [], project: false })) });
    render(<PluginsTab snap={snap()} api={api} />);
    const b = await screen.findByRole("button", { name: /add mcp server/i });
    await vi.waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/open a project first/i)).toBeTruthy();
  });

  it("needs-key button stores a key through a password field", async () => {
    const api = mkApi();
    render(<PluginsTab snap={snap()} api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: /needs key/i }));
    const pw = screen.getByLabelText(/JIRA_TOKEN value/i) as HTMLInputElement;
    expect(pw.type).toBe("password");
    await userEvent.type(pw, "jt");
    await userEvent.click(screen.getByRole("button", { name: /save key/i }));
    expect(api.inventorySetMcpKey).toHaveBeenCalledWith({ server: "jira", var: "JIRA_TOKEN", value: "jt" });
  });

  it("reloads the installed list when the project changes", async () => {
    const api = mkApi();
    const { rerender } = render(<PluginsTab snap={snap()} api={api} />);
    await vi.waitFor(() => expect(api.inventoryInstalled).toHaveBeenCalledTimes(1));
    const other = inv({ ...(snap().data as Record<string, unknown>), memory: { project: "Other", files: [] } });
    rerender(<PluginsTab snap={other} api={api} />);
    await vi.waitFor(() => expect(api.inventoryInstalled).toHaveBeenCalledTimes(2));
  });

  it("shows errors in an alert and backend badges on rows", async () => {
    const api = mkApi({ inventoryAddSkillUrl: vi.fn(async () => ({ error: "git clone failed" })) });
    render(<SkillsTab snap={snap()} used={new Set()} api={api} />);
    expect(within(screen.getByText("hand").closest("li")!).getByText("Sonnet")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /add skill/i }));
    await userEvent.click(screen.getByRole("button", { name: /git url/i }));
    await userEvent.type(screen.getByRole("textbox", { name: /git url/i }), "https://x.y/z");
    await userEvent.click(screen.getByRole("button", { name: /^add$/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/git clone failed/);
  });
});
