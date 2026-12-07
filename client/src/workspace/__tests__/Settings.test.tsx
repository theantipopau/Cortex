import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OverlayApi } from "../api";
import { SettingsDialog } from "../Settings";

function makeApi() {
  return {
      haStatus: vi.fn(async () => ({ status: "not-configured", host: null, last4: null, url: null })),
      haConfigure: vi.fn(async (_v: { url: string; token: string }) => ({ status: "connected", host: "ha.local", last4: "CRET", url: "http://ha.local" })),
    haClear: vi.fn(async () => ({ status: "not-configured", host: null })),
    llmStatus: vi.fn(async () => ({ status: "off", host: null, url: null })),
    llmConfigure: vi.fn(async (_v: { url: string }) => ({ status: "connected", host: "127.0.0.1:8080" })),
    llmClear: vi.fn(async () => ({ status: "off", host: null })),
  };
}
const asApi = (a: ReturnType<typeof makeApi>) => a as unknown as OverlayApi;

describe("SettingsDialog", () => {
  it("token field is a password input", async () => {
    render(<SettingsDialog api={asApi(makeApi())} onClose={() => {}} />);
    expect(await screen.findByLabelText("Access token")).toHaveAttribute("type", "password");
  });

  it("refreshes connector diagnostics from the backend", async () => {
    const api = {
      ...makeApi(),
      workersList: vi.fn(async () => []),
      connectorsRefresh: vi.fn(async () => [{ id: "claude-sonnet", label: "Claude Sonnet", enabled: true, connectors: [{ name: "Blender MCP", power: "blender", status: "configuration failure", reason: "invalid config" }] }]),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const button = await screen.findByRole("button", { name: "Refresh connector status" });
    await userEvent.setup().click(button);
    expect(api.connectorsRefresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("configuration failure")).toBeInTheDocument();
  });

  it("loads and saves the user name used in the Cortex prompt", async () => {
    const api = {
      ...makeApi(),
      profileGet: vi.fn(async () => ({ userName: "the user" })),
      profileSetUserName: vi.fn(async (name: string) => ({ userName: name })),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const input = await screen.findByLabelText("Display name");
    await waitFor(() => expect(input).toHaveValue("the user"));
    const u = userEvent.setup();
    await u.clear(input);
    await u.type(input, "Alex");
    await u.click(screen.getByRole("button", { name: "Save user name" }));
    expect(api.profileSetUserName).toHaveBeenCalledWith("Alex");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save user name" })).toBeDisabled());
  });

  it("sends url+token once, then the token is gone from the field", async () => {
    const api = makeApi();
    render(<SettingsDialog api={asApi(api)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Home Assistant URL"), "http://ha.local:8123");
    await u.type(screen.getByLabelText("Access token"), "SECRET");
    await u.click(screen.getByRole("button", { name: "Save Home Assistant" }));
    expect(api.haConfigure).toHaveBeenCalledWith({ url: "http://ha.local:8123", token: "SECRET" });
    expect(await screen.findByText(/connected/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Access token")).toHaveValue("");
    expect(document.body.innerHTML).not.toContain("SECRET");
  });

  it("shows the error and still clears the token when save fails", async () => {
    const api = makeApi();
    api.haConfigure.mockResolvedValueOnce({ error: "Secure storage unavailable" } as never);
    render(<SettingsDialog api={asApi(api)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Home Assistant URL"), "http://ha.local");
    await u.type(screen.getByLabelText("Access token"), "SECRET");
    await u.click(screen.getByRole("button", { name: "Save Home Assistant" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Secure storage unavailable");
    expect(screen.getByLabelText("Access token")).toHaveValue("");
  });

  it("Clear calls haClear; local LLM section saves url", async () => {
    const api = makeApi();
    render(<SettingsDialog api={asApi(api)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Clear Home Assistant" }));
    expect(api.haClear).toHaveBeenCalled();
    const l = screen.getByLabelText("Server URL");
    await u.clear(l); await u.type(l, "http://127.0.0.1:9000");
    await u.click(screen.getByRole("button", { name: "Save Local LLM" }));
    expect(api.llmConfigure).toHaveBeenCalledWith({ url: "http://127.0.0.1:9000" });
  });

  it("Escape closes", async () => {
    const onClose = vi.fn();
    render(<SettingsDialog api={asApi(makeApi())} onClose={onClose} />);
    await screen.findByLabelText("Access token");
    await userEvent.setup().keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps unchanged Save buttons disabled with a No changes tooltip and masks stored secrets", async () => {
    const api = {
      ...makeApi(),
      haStatus: vi.fn(async () => ({ status: "connected", host: "ha.local", last4: "1234", url: "http://ha.local:8123" })),
      geminiStatus: vi.fn(async () => ({ configured: false, used: 0, cap: 20 })),
      haNotifyGet: vi.fn(async () => ({ service: null })),
      groqStatus: vi.fn(async () => ({ configured: true, source: "keychain", last4: "WXYZ", usageProbe: true })),
      haRemoteGet: vi.fn(async () => ({ enabled: false, entity: "input_text.cortex_command" })),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    expect(await screen.findByText("Connected · ha.local · token ••••1234")).toBeInTheDocument();
    expect(screen.getByLabelText("Home Assistant URL")).toHaveValue("http://ha.local:8123");
    expect(await screen.findByText("Saved · ••••WXYZ")).toBeInTheDocument();
    expect(screen.getByLabelText("Access token")).toHaveValue("");
    expect(screen.getByLabelText("Groq API key")).toHaveValue("");
    const haSave = screen.getByRole("button", { name: "Save Home Assistant" });
    expect(haSave).toBeDisabled();
    expect(haSave).toHaveAttribute("title", "No changes");
    expect(screen.getByRole("button", { name: "Save notify service" })).toHaveAttribute("title", "No changes");
    expect(screen.getByRole("button", { name: "Save Local LLM" })).toHaveAttribute("title", "No changes");
    expect(screen.getByRole("button", { name: "Replace Home Assistant token" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear Home Assistant" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replace Groq key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear Groq key" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Replace Home Assistant token" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Access token"));
    expect(screen.getByLabelText("Access token")).toHaveValue("");
  });

  it("disables an invalid changed form and keeps its validation hint in the tooltip", async () => {
    const api = makeApi();
    render(<SettingsDialog api={asApi(api)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Home Assistant URL"), "http://ha.local:8123");
    const save = screen.getByRole("button", { name: "Save Home Assistant" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", "Enter URL and token");
    await u.click(save);
    expect(api.haConfigure).not.toHaveBeenCalled();
  });

  it("highlights the section at the scroll position", async () => {
    const api = {
      ...makeApi(),
      geminiStatus: vi.fn(async () => ({ configured: false, used: 0, cap: 20 })),
      haNotifyGet: vi.fn(async () => ({ service: null })),
      haRemoteGet: vi.fn(async () => ({ enabled: false, entity: "input_text.cortex_command" })),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const content = document.querySelector(".settings-content") as HTMLElement;
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue({ top: 0, height: 600, bottom: 600, left: 0, right: 800, width: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const top = (id: string, y: number) => vi.spyOn(document.getElementById(id) as HTMLElement, "getBoundingClientRect").mockReturnValue({ top: y, height: 180, bottom: y + 180, left: 0, right: 800, width: 800, x: 0, y, toJSON: () => ({}) } as DOMRect);
    top("settings-connections", -300); top("settings-cortex", -20); top("settings-providers", 240); top("settings-remote", 480);
    fireEvent.scroll(content);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cortex" })).toHaveAttribute("aria-current", "true"));
  });

  it("keeps Remote access and Display active after a click until the user scrolls", async () => {
    const api = {
      ...makeApi(),
      geminiStatus: vi.fn(async () => ({ configured: false, used: 0, cap: 20 })),
      haNotifyGet: vi.fn(async () => ({ service: null })),
      haRemoteGet: vi.fn(async () => ({ enabled: false, entity: "input_text.cortex_command" })),
      winDisplays: vi.fn(async () => [
        { id: "1", label: "Primary", primary: true, width: 2560, height: 1440 },
        { id: "2", label: "Side", primary: false, width: 1920, height: 1080 },
      ]),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} onDisplay={() => {}} />);
    const content = document.querySelector(".settings-content") as HTMLElement;
    const remote = await screen.findByRole("button", { name: "Remote access" });
    const display = await screen.findByRole("button", { name: "Display" });

    fireEvent.click(remote);
    expect(remote).toHaveAttribute("aria-current", "true");
    fireEvent.click(display);
    expect(display).toHaveAttribute("aria-current", "true");

    vi.spyOn(content, "getBoundingClientRect").mockReturnValue({ top: 0, height: 600, bottom: 600, left: 0, right: 800, width: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const top = (id: string, y: number) => vi.spyOn(document.getElementById(id) as HTMLElement, "getBoundingClientRect").mockReturnValue({ top: y, height: 180, bottom: y + 180, left: 0, right: 800, width: 800, x: 0, y, toJSON: () => ({}) } as DOMRect);
    top("settings-connections", -300); top("settings-cortex", -20); top("settings-providers", 240); top("settings-remote", 300); top("settings-display", 500);

    fireEvent.scroll(content);
    expect(display).toHaveAttribute("aria-current", "true");
    fireEvent.wheel(content);
    fireEvent.scroll(content);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cortex" })).toHaveAttribute("aria-current", "true"));
    expect(display).not.toHaveAttribute("aria-current");
  });
});

describe("SettingsDialog busy", () => {
  it("disables Save/Clear/Reset while pending and double click sends one request", async () => {
    const api = makeApi();
    let release!: (v: unknown) => void;
    api.haConfigure.mockImplementationOnce(() => new Promise((r) => { release = r; }) as never);
    render(<SettingsDialog api={asApi(api)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Home Assistant URL"), "http://ha.local");
    await u.type(screen.getByLabelText("Access token"), "SECRET");
    const save = screen.getByRole("button", { name: "Save Home Assistant" });
    await u.dblClick(save);
    expect(api.haConfigure).toHaveBeenCalledTimes(1);
    expect(save).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear Home Assistant" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear Local LLM" })).toBeDisabled();
    release({ status: "connected", host: "ha.local" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Clear Home Assistant" })).toBeEnabled());
    expect(screen.getByLabelText("Access token")).toHaveValue("");
  });

  it("gemini key is saved once, never shown, and usage reads N / cap", async () => {
    const api = { ...makeApi(), geminiStatus: vi.fn(async () => ({ configured: false, used: 3, cap: 20 })), geminiConfigure: vi.fn(async (_k: string) => ({ configured: true, used: 3, cap: 20 })), geminiClear: vi.fn(), haNotifyGet: vi.fn(async () => ({ service: null })), haNotifySet: vi.fn(async (n: string) => ({ service: n || null })) };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const u = userEvent.setup();
    expect(await screen.findByText(/Images today: 3 \/ 20/)).toBeInTheDocument();
    const k = screen.getByLabelText("Gemini API key");
    expect(k).toHaveAttribute("type", "password");
    await u.type(k, "AIzaSECRET");
    await u.click(screen.getByRole("button", { name: "Save Gemini key" }));
    expect(api.geminiConfigure).toHaveBeenCalledWith("AIzaSECRET");
    expect(await screen.findByText(/Key saved/)).toBeInTheDocument();
    expect(k).toHaveValue("");
    expect(document.body.innerHTML).not.toContain("AIzaSECRET");
  });

  it("cortex key is checked and saved once, never shown, and an error from Anthropic is shown", async () => {
    const api = { ...makeApi(), cortexKeyStatus: vi.fn(async () => ({ configured: false, last4: null })), cortexKeyConfigure: vi.fn(async (k: string) => (k.endsWith("bad") ? { error: "Anthropic rejected this key (HTTP 401); it was not saved." } : { configured: true, last4: "wxyz" })), cortexKeyClear: vi.fn(async () => ({ configured: false, last4: null })) };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const u = userEvent.setup();
    expect(await screen.findByText(/using Claude Code login/)).toBeInTheDocument();
    const k = screen.getByLabelText("Anthropic API key");
    expect(k).toHaveAttribute("type", "password");
    await u.type(k, "sk-ant-bad");
    await u.click(screen.getByRole("button", { name: "Save Cortex key" }));
    expect(await screen.findByText(/rejected this key/)).toBeInTheDocument();
    await u.type(k, "sk-ant-SECRETwxyz");
    await u.click(screen.getByRole("button", { name: "Save Cortex key" }));
    expect(api.cortexKeyConfigure).toHaveBeenLastCalledWith("sk-ant-SECRETwxyz", { baseUrl: "" });
    expect(await screen.findByText(/••••wxyz/)).toBeInTheDocument();
    expect(k).toHaveValue("");
    expect(document.body.innerHTML).not.toContain("SECRET");
  });

  it("ha notify service saves when valid and is rejected client-side when not", async () => {
    const api = { ...makeApi(), haNotifyGet: vi.fn(async () => ({ service: null })), haNotifySet: vi.fn(async (n: string) => ({ service: n || null })) };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const u = userEvent.setup();
    const f = await screen.findByLabelText("Notify service");
    await u.type(f, "Bad Name");
    await u.click(screen.getByRole("button", { name: "Save notify service" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/lowercase/);
    expect(api.haNotifySet).not.toHaveBeenCalled();
    await u.clear(f);
    await u.type(f, "mobile_app_phone");
    await u.click(screen.getByRole("button", { name: "Save notify service" }));
    expect(api.haNotifySet).toHaveBeenCalledWith("mobile_app_phone");
  });

  it("remote commands are off by default, warn, validate the entity and save", async () => {
    const api = { ...makeApi(), haRemoteGet: vi.fn(async () => ({ enabled: false, entity: "input_text.cortex_command" })), haRemoteSet: vi.fn(async (v: { enabled: boolean; entity: string }) => v) };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const u = userEvent.setup();
    const box = await screen.findByLabelText(/Allow Home Assistant to command Cortex/);
    expect(box).not.toBeChecked();
    expect(screen.getByText(/can make Cortex edit files/)).toBeInTheDocument();
    const ent = screen.getByLabelText("Command entity");
    await u.clear(ent); await u.type(ent, "sensor.x");
    const save = screen.getByRole("button", { name: "Save remote commands" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", "Enter an input_text entity");
    await u.click(save);
    expect(api.haRemoteSet).not.toHaveBeenCalled();
    await u.clear(ent); await u.type(ent, "input_text.cortex_command"); await u.click(box);
    await u.click(screen.getByRole("button", { name: "Save remote commands" }));
    expect(api.haRemoteSet).toHaveBeenCalledWith({ entity: "input_text.cortex_command", enabled: true });
  });
});

describe("Groq usage probe setting", () => {
  it("defaults on, sends a value, and flips off from Settings", async () => {
    const api = {
      ...makeApi(),
      geminiStatus: vi.fn(async () => ({ configured: false, used: 0, cap: 20 })),
      haNotifyGet: vi.fn(async () => ({ service: null })),
      groqStatus: vi.fn(async () => ({ configured: true, source: "keychain", usageProbe: true })),
      groqUsageProbeSet: vi.fn(async (on: boolean) => ({ configured: true, source: "keychain", usageProbe: on })),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const box = await screen.findByLabelText(/Refresh Groq usage every 30 minutes/);
    expect(await screen.findByText(/Saved · ••••/)).toBeInTheDocument();
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(api.groqUsageProbeSet).toHaveBeenCalledWith(false);
    await waitFor(() => expect(box).not.toBeChecked());
  });
});

describe("API worker settings", () => {
  it("shows the Alibaba free-quota warning every time it is enabled", async () => {
    const warning = "Enable Free Quota Only in the Model Studio console first.";
    const status = (id: string, enabled: boolean) => ({
      id, label: id === "zai" ? "Z.AI" : "Alibaba Qwen", configured: false, source: null, last4: null,
      enabled, readOnly: true as const, models: [], defaultModel: "",
      ...(id === "alibaba" ? { warning } : {}),
    });
    const api = {
      ...makeApi(),
      apiWorkerStatus: vi.fn(async (id: string) => status(id, false)),
      apiWorkerSetEnabled: vi.fn(async (id: string, enabled: boolean) => status(id, enabled)),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const box = await screen.findByLabelText("Enable Alibaba Qwen");
    await waitFor(() => expect(box).toBeEnabled());
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
    await userEvent.click(box);
    expect(await screen.findByText(warning)).toBeInTheDocument();
    expect(api.apiWorkerSetEnabled).toHaveBeenCalledWith("alibaba", true);
  });
});

describe("SettingsDialog allowed commands", () => {
  it("loads, marks missing files, saves, and shows rejected entries", async () => {
    const api = {
      ...makeApi(),
      haRemoteGet: vi.fn(async () => ({ enabled: false, entity: "input_text.cortex_command" })),
      allowedGet: vi.fn(async () => ({
        file: "E:/p/.cortex/allowed-commands.json", exists: true,
        commands: ["Tools/Validation/validate_all.cmd", "Tools/Unreal/missing.cmd"],
        entries: [
          { command: "Tools/Validation/validate_all.cmd", file: "E:/p/Tools/Validation/validate_all.cmd", resolves: true },
          { command: "Tools/Unreal/missing.cmd", file: null, resolves: false },
        ],
        rejected: [], truncated: false, error: null, limited: false, hint: null,
      })),
      allowedSave: vi.fn(async () => ({
        file: "E:/p/.cortex/allowed-commands.json", exists: true,
        commands: ["Tools/Validation/validate_all.cmd"],
        entries: [{ command: "Tools/Validation/validate_all.cmd", file: "E:/p/Tools/Validation/validate_all.cmd", resolves: true }],
        rejected: [{ index: 1, command: "bad; rm -rf /", reason: "contains a shell metacharacter" }],
        truncated: false, error: null, limited: false, hint: null,
      })),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Cortex" }));
    const box = await screen.findByLabelText("Allowed commands (one per line)");
    await waitFor(() => expect(box).toHaveValue("Tools/Validation/validate_all.cmd\nTools/Unreal/missing.cmd"));
    expect(screen.getByText("missing file")).toBeInTheDocument();
    await u.clear(box);
    await u.type(box, "Tools/Validation/validate_all.cmd\nbad; rm -rf /");
    await u.click(screen.getByRole("button", { name: "Save allowed commands" }));
    expect(api.allowedSave).toHaveBeenCalledWith(["Tools/Validation/validate_all.cmd", "bad; rm -rf /"]);
    expect(await screen.findByText(/shell metacharacter/)).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveValue("Tools/Validation/validate_all.cmd"));
  });

  it("shows per-worker enforcement and never a universal block claim", async () => {
    const api = {
      ...makeApi(),
      allowedGet: vi.fn(async () => ({
        file: "E:/p/.cortex/allowed-commands.json", exists: true, commands: [],
        entries: [], rejected: [], truncated: false, error: null, limited: false, hint: null,
      })),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Cortex" }));
    expect(await screen.findByText("enforced through tool permissions")).toBeInTheDocument();
    expect(screen.getByText("advisory task instruction plus post-run command review")).toBeInTheDocument();
    expect(screen.getByText("sandboxed; list is advisory")).toBeInTheDocument();
    expect(screen.getByText(/not a universal block/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Allowed-command enforcement by worker" })).not.toHaveTextContent(/blocks commands for every worker/i);
  });
});

// 3.1.6: one "Add AI" box recognises a pasted key and switches the provider on after one test call.
describe("Add AI", () => {
  const CATALOG = [
    { id: "zai", label: "Z.AI", accent: "#818cf8", initials: "Z", trains: false, readOnly: true as const, keyUrl: "https://z.ai/manage-apikey/apikey-list", limits: "Free Flash models" },
    { id: "gemini", label: "Gemini", accent: "#4285f4", initials: "G", trains: true, readOnly: true as const, keyUrl: "https://aistudio.google.com/app/apikey", limits: "Free Flash models with daily limits" },
    { id: "openrouter", label: "OpenRouter", accent: "#f87171", initials: "OR", trains: false, readOnly: true as const, keyUrl: "https://openrouter.ai/settings/keys", limits: "About 50 requests a day" },
    { id: "mistral", label: "Mistral", accent: "#facc15", initials: "M", trains: true, readOnly: true as const, keyUrl: "https://console.mistral.ai/api-keys", limits: "Free Experiment plan" },
    { id: "freellmapi", label: "FreeLLMAPI (local)", accent: "#a3e635", initials: "FL", trains: true, readOnly: true as const, keyUrl: "https://github.com/tashfeenahmed/freellmapi", limits: "Your own router" },
  ];
  const setup = (add: (key: string, id?: string) => unknown) => {
    const configured = new Set<string>();
    const status = (id: string) => ({ id, label: id, configured: configured.has(id), source: configured.has(id) ? "keychain" : null, last4: configured.has(id) ? "1234" : null, enabled: configured.has(id), readOnly: true as const, models: [], defaultModel: "" });
    const api = {
      ...makeApi(),
      apiWorkerCatalog: vi.fn(async () => CATALOG),
      apiWorkerStatus: vi.fn(async (id: string) => status(id)),
      apiWorkerAdd: vi.fn(async (key: string, id?: string) => { const r = add(key, id) as { added?: string }; if (r.added) configured.add(r.added); return r; }),
      apiWorkerTest: vi.fn(async () => ({ ok: true, model: "m" })),
      apiWorkerSetEnabled: vi.fn(async (id: string) => status(id)),
      apiWorkerClear: vi.fn(async (id: string) => status(id)),
    };
    render(<SettingsDialog api={asApi(api as never)} onClose={() => {}} />);
    return api;
  };
  const row = async (label: string) => within(await screen.findByRole("group", { name: label }));

  it('pasting a recognised key adds the provider and shows "Works · <model>"', async () => {
    const api = setup(() => ({ added: "openrouter", model: "google/gemma-4-31b-it:free" }));
    const box = await screen.findByLabelText("Paste an API key");
    expect(box).toHaveAttribute("type", "password");
    await userEvent.type(box, "sk-or-v1-abc");
    await userEvent.click(screen.getByRole("button", { name: "Add AI" }));
    expect(api.apiWorkerAdd).toHaveBeenCalledWith("sk-or-v1-abc", undefined);
    expect(await (await row("OpenRouter")).findByText("Works · google/gemma-4-31b-it:free")).toBeInTheDocument();
    expect(box).toHaveValue("");
  });

  it("an unrecognised key shows the provider picker, and picking one adds it", async () => {
    const api = setup((_key, id) => (id ? { added: id, model: "mistral-small-latest" } : { pick: ["zai", "alibaba", "gemini", "openrouter", "mistral", "freellmapi"] }));
    await userEvent.type(await screen.findByLabelText("Paste an API key"), "a".repeat(32));
    await userEvent.click(screen.getByRole("button", { name: "Add AI" }));
    expect(await screen.findByText("Which provider is this key for?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mistral" }));
    expect(api.apiWorkerAdd).toHaveBeenLastCalledWith("a".repeat(32), "mistral");
    expect(await (await row("Mistral")).findByText("Works · mistral-small-latest")).toBeInTheDocument();
    expect(screen.queryByText("Which provider is this key for?")).not.toBeInTheDocument();
  });

  it("a failed test shows the provider's message and leaves the row unconfigured", async () => {
    setup(() => ({ error: "gemini HTTP 400: API key not valid", id: "gemini" }));
    await userEvent.type(await screen.findByLabelText("Paste an API key"), "AIzaBad");
    await userEvent.click(screen.getByRole("button", { name: "Add AI" }));
    const gem = await row("Gemini");
    expect(await gem.findByText(/API key not valid/)).toBeInTheDocument();
    expect(gem.getByLabelText("Enable Gemini")).not.toBeChecked();
    expect(gem.getByLabelText("Enable Gemini")).toBeDisabled();
  });

  it("Gemini, Mistral and FreeLLMAPI rows show the training note", async () => {
    setup(() => ({}));
    const note = "This free tier may use your prompts for training";
    for (const label of ["Gemini", "Mistral", "FreeLLMAPI (local)"]) expect((await row(label)).getByText(note)).toBeInTheDocument();
    expect((await row("OpenRouter")).queryByText(note)).not.toBeInTheDocument();
  });

  it("the FreeLLMAPI row says it must be running and links to its GitHub page", async () => {
    setup(() => ({}));
    const fl = await row("FreeLLMAPI (local)");
    expect(fl.getByText(/must be running on this PC \(port 31415, or 3001 for Docker\)/)).toBeInTheDocument();
    expect(fl.getByRole("link", { name: /Get FreeLLMAPI/ })).toHaveAttribute("href", "https://github.com/tashfeenahmed/freellmapi");
    expect((await row("OpenRouter")).getByRole("link", { name: /Get a free key/ })).toHaveAttribute("href", "https://openrouter.ai/settings/keys");
  });
});
