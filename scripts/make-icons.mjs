// Renders every Cortex icon from the two mark sources in assets-src/ (local, no network).
// Usage: cd overlay && node scripts/make-icons.mjs
// Tile as in folds-mark.html: rounded 22%, gradient #2a2152 -> #0e0c1c, 1 px #3a2f6b edge, soft violet glow.
// Below 48 px the small mark (outer fold, core, four points) is used so it stays crisp.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const inner = (file) => readFileSync(join(root, "assets-src", file), "utf8").replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, "");
const FULL = inner("cortex-mark.svg");
const SMALL = inner("cortex-mark-small.svg");

/**
 * One app tile at `size` px. Small sizes get a tighter tile and no glow (it would only blur);
 * `bleed` fills the square edge to edge (iOS masks it).
 */
function tile(size, bleed = false) {
  const small = size < 48;
  const pad = small || bleed ? 0 : 0.06 * size;          // room for the glow
  const t = size - pad * 2;                      // tile edge
  const mark = t * (small ? 0.78 : 0.66);        // 40/60 in the mockup
  const off = pad + (t - mark) / 2;
  const glow = small || bleed ? "" : `<filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(size * 0.03).toFixed(2)}"/></filter>
    <rect x="${pad}" y="${pad + size * 0.02}" width="${t}" height="${t}" rx="${t * 0.22}" fill="#3c28a0" opacity=".35" filter="url(#glow)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs><linearGradient id="tile" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#2a2152"/><stop offset="1" stop-color="#0e0c1c"/></linearGradient></defs>
  ${glow}
  ${bleed ? `<rect width="${t}" height="${t}" fill="url(#tile)"/>` : `<rect x="${pad + 0.5}" y="${pad + 0.5}" width="${t - 1}" height="${t - 1}" rx="${t * 0.22}" fill="url(#tile)" stroke="#3a2f6b" stroke-width="1"/>`}
  <svg x="${off}" y="${off}" width="${mark}" height="${mark}" viewBox="0 0 48 48" fill="none">${small ? SMALL : FULL}</svg>
</svg>`;
}

const png = (size, bleed) => Buffer.from(new Resvg(tile(size, bleed), { fitTo: { mode: "width", value: size } }).render().asPng());

const out = {
  "electron/assets/cortex.png": png(256),
  "electron/assets/cortex-512.png": png(512),
  "electron/assets/cortex-1024.png": png(1024),
  // iOS rounds the corners itself, so the touch icon is a full-bleed square.
  "electron/assets/apple-touch-icon.png": png(180, true),
  "client/public/cortex.png": png(32),
};
out["electron/assets/cortex.ico"] = await pngToIco([16, 24, 32, 48, 64, 128, 256].map((s) => png(s)));
for (const [file, buf] of Object.entries(out)) {
  writeFileSync(join(root, file), buf);
  console.log(`${file}  ${buf.length} bytes`);
}
if (process.argv.includes("--preview")) {
  for (const s of [16, 32, 180, 1024]) writeFileSync(join(process.argv[process.argv.indexOf("--preview") + 1], `cortex-${s}.png`), png(s));
}
