import { describe, expect, it } from "vitest";
import { DEFAULT_PINNED_GAUGES, GAUGE_OPTIONS, gaugeOptions, orderGauges, sanitizePinnedGauges } from "./gauge-prefs";

describe("gauge preferences", () => {
  it("has one option for each of the nine top-bar gauges and never a Sonnet gauge", () => {
    expect(GAUGE_OPTIONS.map((g) => g.id)).toEqual([
      "claude-5h", "claude-week", "antigravity", "codex", "copilot", "groq", "zai", "alibaba", "freebuff",
    ]);
    expect((GAUGE_OPTIONS.map((g) => g.id) as readonly string[]).includes("sonnet")).toBe(false);
    expect(GAUGE_OPTIONS.some((g) => /sonnet/i.test(g.label))).toBe(false);
  });

  it("defaults to the requested six and restores them after invalid input", () => {
    expect(DEFAULT_PINNED_GAUGES).toEqual(["claude-5h", "claude-week", "freebuff", "antigravity", "codex", "groq"]);
    expect(sanitizePinnedGauges(["nope", "groq", "groq"])).toEqual(["groq"]);
    expect(sanitizePinnedGauges([])).toEqual(DEFAULT_PINNED_GAUGES);
  });

  it("puts pinned readings first and keeps every unpinned reading after them", () => {
    const items = [{ id: "codex" }, { id: "groq" }, { id: "zai" }, { id: "freebuff" }];
    expect(orderGauges(items, ["zai", "codex"]).map((x) => x.id)).toEqual(["zai", "codex", "groq", "freebuff"]);
  });
});

// 3.1.6: a registry provider's gauge can be pinned like the built-in ones.
describe("catalog gauge options", () => {
  const catalog = [{ id: "openrouter", label: "OpenRouter", accent: "#f87171", initials: "OR", trains: false, readOnly: true as const, keyUrl: "https://openrouter.ai/settings/keys", limits: "" }];
  it("lists a catalog provider after the built-in gauges and keeps it when pinned", () => {
    expect(gaugeOptions(catalog).map((g) => g.id).slice(-2)).toEqual(["freebuff", "openrouter"]);
    expect(gaugeOptions(catalog).some((g) => g.id === "zai" && g.label === "Z.AI")).toBe(true);
    expect(sanitizePinnedGauges(["openrouter", "nope"], catalog)).toEqual(["openrouter"]);
  });
});
