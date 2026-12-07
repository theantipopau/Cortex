import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const brand = readFileSync(join(SRC, "brand.css"), "utf8");
const token = (name: string) => brand.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6});`))![1]!;

/** WCAG 2.x relative luminance contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return /\.(css|tsx)$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

describe("Cortex look contrast", () => {
  it("knows a black/white pair is 21:1", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  for (const bg of ["--c-bg", "--c-panel", "--c-raised", "--c-raised-2"]) {
    it(`body text and dim text pass 4.5:1 on ${bg}`, () => {
      expect(contrast(token("--c-text"), token(bg))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("--c-dim"), token(bg))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("brand, live, warn and critical pass 3:1 on the panel", () => {
    for (const name of ["--c-brand", "--c-live", "--c-warn", "--c-crit"]) {
      expect(contrast(token(name), token("--c-panel")), name).toBeGreaterThanOrEqual(3);
    }
  });

  it("no stylesheet still uses the old teal", () => {
    // Old single teal (dashboard #2EE6C5, overlay #2dd4bf, wall #5fe0c0) is split into --c-brand and --c-live.
    const old = /#2ee6c5|#2dd4bf|#5fe0c0|rgba\(\s*(46,\s*230,\s*197|45,\s*212,\s*191|95,\s*224,\s*192)\s*,/i;
    const offenders = cssFiles(SRC).filter((file) => old.test(readFileSync(file, "utf8")));
    expect(offenders.map((f) => f.slice(SRC.length))).toEqual([]);
  });

  it("no stylesheet still uses the --dash-teal token", () => {
    const offenders = cssFiles(SRC).filter((file) => /--dash-teal/.test(readFileSync(file, "utf8")));
    expect(offenders.map((f) => f.slice(SRC.length))).toEqual([]);
  });
});
