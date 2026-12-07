import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const TOKENS = [
  "--text-xs", "--text-sm", "--text-body", "--text-subtitle", "--text-title", "--text-display",
  "--weight-regular", "--weight-medium", "--weight-semibold",
];

// The Cortex look (spec 2026-12-02-cortex-look-design.md): Graphite surfaces, violet brand, mint live.
const BRAND: Record<string, string> = {
  "--c-bg": "#0c0d10",
  "--c-panel": "#121318",
  "--c-raised": "#15171c",
  "--c-raised-2": "#181a20",
  "--c-line": "#23262d",
  "--c-line-strong": "#2f333c",
  "--c-text": "#e7e8ec",
  "--c-dim": "#8b93a3",
  "--c-brand": "#a78bfa",
  "--c-live": "#5eead4",
  "--c-warn": "#fbbf24",
  "--c-crit": "#fb7185",
  "--c-off": "#5c6878",
  "--c-gradient": "linear-gradient(135deg, #a78bfa, #5eead4)",
};

describe("Cortex typography tokens", () => {
  const css = read("./typography.css");

  it("declares every required token", () => {
    for (const token of TOKENS) expect(css).toContain(`${token}:`);
  });

  it("keeps the 12 px floor and the dashboard font aliases", () => {
    // 3.1.6: the font families moved to brand.css (Sora/Inter/Geist Mono); the scale and aliases stay here.
    expect(css).toMatch(/--text-xs:\s*12px/);
    expect(css).toMatch(/--dash-sans:\s*var\(--font-ui\)/);
    expect(css).toMatch(/--dash-mono:\s*var\(--font-mono\)/);
  });

  it("loads the locally bundled fonts and keeps JetBrains Mono for terminals", () => {
    const main = read("./main.tsx");
    // 3.1.6: Sora and Inter replace Geist Sans as the display and interface faces.
    expect(main).toContain("@fontsource/sora");
    expect(main).toContain("@fontsource/inter");
    expect(main).toContain("@fontsource/geist-mono");
    expect(main).toContain("@fontsource/jetbrains-mono");
    expect(main).toContain("./typography.css");
  });
});

describe("Cortex brand tokens", () => {
  const brand = read("../brand.css");
  const value = (token: string) => brand.match(new RegExp(`${token}:\\s*([^;]+);`))?.[1]?.trim();

  it("brand.css defines every token with the spec's values", () => {
    for (const [token, expected] of Object.entries(BRAND)) expect(value(token)?.toLowerCase(), token).toBe(expected);
  });

  it("uses Sora for display, Inter for text and Geist Mono for numbers", () => {
    expect(value("--font-display")).toMatch(/^"Sora"/);
    expect(value("--font-ui")).toMatch(/^"Inter"/);
    expect(value("--font-mono")).toMatch(/^"Geist Mono"/);
  });

  it("never loads a font from a CDN", () => {
    expect(brand).not.toMatch(/https?:\/\//);
  });

  it("every client entry imports brand.css", () => {
    for (const entry of ["./main.tsx", "../wall/main.tsx", "../wall/audit.tsx", "./dashboard/screenshot.tsx"]) {
      expect(read(entry), entry).toMatch(/import "(\.\.\/)+brand\.css"|import "\.\/brand\.css"/);
    }
  });

  it("every entry bundles Sora, Inter and Geist Mono", () => {
    for (const entry of ["./main.tsx", "../wall/main.tsx", "../wall/audit.tsx"]) {
      const text = read(entry);
      for (const pkg of ["@fontsource/sora", "@fontsource/inter", "@fontsource/geist-mono"]) expect(text, `${entry} ${pkg}`).toContain(pkg);
    }
  });
});
