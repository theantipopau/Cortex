'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Jobs save screenshots here: Docs/evidence (project convention) and .cortex/captures (the app's capture tool).
const DIRS = ['Docs/evidence', '.cortex/captures'];
const IMG = /\.(png|jpe?g|webp)$/i; // nativeImage can thumbnail these
const MEDIA = /\.(png|jpe?g|webp|gif|mp4|webm)$/i; // what the Summary shows and the evidence protocol serves
const VIDEO = /\.(mp4|webm)$/i;
const MAX_FILES = 5000; // ponytail: walk stops here; an index file if evidence folders grow past it
const MAX_DEPTH = 5;

function walk(dir, depth, out, json) {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= MAX_FILES) return;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, depth + 1, out, json);
    else if (e.isFile() && MEDIA.test(e.name)) {
      try { out.push({ abs: p, at: fs.statSync(p).mtimeMs }); } catch { /* deleted mid-walk */ }
    } else if (json && e.isFile() && /\.json$/i.test(e.name)) json.push(p);
  }
}

const kindOf = (f) => (VIDEO.test(f) ? 'video' : /\.gif$/i.test(f) ? 'gif' : 'image');

/** A run's caption: "summary" (and "status") from result.json, else the first JSON file in the folder that has one. */
function captionOf(dir, jsonFiles) {
  const here = jsonFiles.filter((f) => path.dirname(f) === dir || path.dirname(f) === path.dirname(dir) && path.basename(f, '.json') === path.basename(dir))
    .sort((a, b) => (/result\.json$/i.test(b) ? 1 : 0) - (/result\.json$/i.test(a) ? 1 : 0));
  for (const f of here) {
    try {
      const st = fs.statSync(f);
      if (st.size > 512 * 1024) continue;
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const summary = j && typeof j.summary === 'string' ? j.summary : j && typeof j.verdict === 'string' ? j.verdict : null;
      if (summary) return { caption: summary.replace(/\s+/g, ' ').slice(0, 400), status: typeof j.status === 'string' ? j.status.slice(0, 20) : null };
    } catch { /* not a report */ }
  }
  return { caption: null, status: null };
}

/**
 * Evidence for the Summary tab. Images get small JPEG thumbnails (full images can be 4K PNGs, too big
 * for IPC); full images, GIFs and videos load through the cortex-evidence: protocol, which serves only
 * files inside the evidence folders. makeThumb(abs) -> data URL (nativeImage in main.js, a stub in tests).
 */
function createEvidence({ getProjectPath, makeThumb }) {
  const cache = new Map(); // abs|mtime -> thumb
  function roots() {
    const root = getProjectPath();
    return root ? DIRS.map((d) => path.resolve(root, d)) : [];
  }
  function thumb(f, keep) {
    const key = `${f.abs}|${f.at}`;
    keep.add(key);
    if (!cache.has(key)) { try { cache.set(key, IMG.test(f.abs) ? makeThumb(f.abs) : null); } catch { cache.set(key, null); } }
    return cache.get(key);
  }
  const relOf = (root, abs) => path.relative(root, abs).split(path.sep).join('/');
  return {
    list(limit = 8) {
      const root = getProjectPath();
      if (!root) return [];
      const files = [];
      for (const d of roots()) walk(d, 0, files);
      files.sort((a, b) => b.at - a.at);
      const keep = new Set();
      const out = files.slice(0, Math.max(1, Math.min(24, limit))).map((f) => ({ rel: relOf(root, f.abs), at: f.at, kind: kindOf(f.abs), thumb: thumb(f, keep) }));
      for (const k of cache.keys()) if (!keep.has(k)) cache.delete(k);
      return out;
    },
    /** Newest runs (one folder each), newest media first, with the folder's report as the caption. */
    runs(maxRuns = 6, perRun = 12) {
      const root = getProjectPath();
      if (!root) return [];
      const files = []; const json = [];
      for (const d of roots()) walk(d, 0, files, json);
      const groups = new Map();
      for (const f of files) {
        const dir = path.dirname(f.abs);
        const g = groups.get(dir) || { dir, at: 0, files: [] };
        g.files.push(f);
        g.at = Math.max(g.at, f.at);
        groups.set(dir, g);
      }
      const keep = new Set();
      const out = [...groups.values()].sort((a, b) => b.at - a.at).slice(0, Math.max(1, Math.min(12, maxRuns))).map((g) => {
        const items = g.files.sort((a, b) => b.at - a.at).slice(0, Math.max(1, Math.min(24, perRun)));
        return {
          dir: relOf(root, g.dir), at: g.at, count: g.files.length, ...captionOf(g.dir, json),
          items: items.map((f) => ({ rel: relOf(root, f.abs), at: f.at, kind: kindOf(f.abs), thumb: thumb(f, keep) })),
        };
      });
      for (const k of cache.keys()) if (!keep.has(k)) cache.delete(k);
      return out;
    },
    /** Thumbnail data URL for one evidence image, or null. */
    thumbOf(rel) { const abs = this.resolve(rel); if (!abs || !IMG.test(abs)) return null; try { return makeThumb(abs); } catch { return null; } },
    /** Absolute path of an evidence image or video, or null when rel points outside the evidence folders. */
    resolve(rel) {
      const root = getProjectPath();
      if (!root || typeof rel !== 'string' || rel.length > 1000 || !MEDIA.test(rel)) return null;
      const abs = path.resolve(root, rel);
      return roots().some((d) => abs.startsWith(d + path.sep)) && fs.existsSync(abs) ? abs : null;
    },
  };
}

module.exports = { createEvidence, MEDIA };
