'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listProjectMcp, findFreebuffConnectors } = require('../powers');

/** @typedef {import('./types.js').Collector} Collector */

const GENERIC_ERROR = 'inventory unreadable';
const MEM_CAP = 256 * 1024;
const MEM_NAME = /^[\w.-]+\.md$/;
const EMPTY = { skills: [], plugins: [], memory: { project: null, files: [] }, missing: [] };

// Claude Code names project folders by replacing every non-alphanumeric char with '-'
// (E:\SampleProject -> E--SampleProject, E:\Home Assistant -> E--Home-Assistant).
const slugOf = (p) => String(p).replace(/[^A-Za-z0-9]/g, '-');

const dirs = (d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
const JSON_CAP = 1024 * 1024;
const readJson = (f, cap = JSON_CAP) => {
  if (fs.statSync(f).size > cap) throw new Error('too large');
  const t = fs.readFileSync(f, 'utf8'); return t.trim() ? JSON.parse(t) : {};
};
const clip = (s, n) => String(s).slice(0, n);

// Front matter: only name/description lines; the SKILL.md body is never kept.
function frontMatter(file) {
  let t;
  try { t = fs.readFileSync(file, 'utf8').slice(0, 4096); } catch { return {}; }
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(t);
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

function claudeScan(home, skills, plugins) {
  let ok = false;
  try {
    const sk = path.join(home, 'skills');
    for (const dir of fs.readdirSync(sk)) {
      if (dir.startsWith('.cortex-tmp-')) continue; // an install in progress
      // statSync follows symlinks/junctions, unlike Dirent.isDirectory()
      try { if (!fs.statSync(path.join(sk, dir)).isDirectory()) continue; } catch { continue; }
      const fm = frontMatter(path.join(sk, dir, 'SKILL.md'));
      const s = { tool: 'claude', name: clip(fm.name || dir, 80) };
      if (fm.description) s.description = clip(fm.description, 300);
      if (fs.existsSync(path.join(sk, dir, '.cortex-installed.json'))) s.cortex = true;
      skills.push(s);
    }
    ok = true;
  } catch { /* plugins still count */ }
  try {
    const j = readJson(path.join(home, 'plugins', 'installed_plugins.json'));
    const p = j && typeof j.plugins === 'object' && j.plugins ? j.plugins : {};
    for (const k of Object.keys(p)) plugins.push({ tool: 'claude', name: clip(k, 120), kind: 'plugin' });
    ok = true;
  } catch { /* skills still count */ }
  if (!ok) throw new Error('claude inventory not found');
}

function freebuffScan(root, skills) {
  const base = path.join(root, 'account-skills');
  for (const acct of dirs(base)) {
    let j;
    // skills carry full instructions: real files are ~2.4 MB for 50 skills
    try { j = readJson(path.join(base, acct, 'current.json'), 16 * JSON_CAP); } catch { continue; }
    const list = j && j.settings && Array.isArray(j.settings.skills) ? j.settings.skills : [];
    for (const s of list) {
      if (!s || typeof s.name !== 'string') continue;
      const o = { tool: 'freebuff', name: clip(s.name, 80) };
      if (typeof s.description === 'string' && s.description) o.description = clip(s.description, 300);
      skills.push(o);
    }
  }
}

function antigravityScan(root, cfg, skills, plugins) {
  for (const n of dirs(path.join(root, 'builtin', 'skills'))) skills.push({ tool: 'antigravity', name: clip(n, 80) });
  // server NAMES only; env/args/url/headers are never copied
  try {
    const j = readJson(cfg);
    const servers = j && typeof j.mcpServers === 'object' && j.mcpServers ? j.mcpServers : {};
    for (const k of Object.keys(servers)) plugins.push({ tool: 'antigravity', name: clip(k, 80), kind: 'mcp' });
  } catch { /* skills still count */ }
}

// Skills other tools install (shared ~/.agents, Codex, Copilot). Cortex can pass these to any worker
// too (skills.js). An empty list is not "missing": most people have none.
function sharedScan(home, skills) {
  const seen = new Set();
  for (const d of ['.agents', '.codex', '.copilot']) {
    const root = path.join(home, d, 'skills');
    let names = [];
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const dir of names) {
      if (dir.startsWith('.') || seen.has(dir)) continue;
      try { if (!fs.statSync(path.join(root, dir)).isDirectory()) continue; } catch { continue; }
      seen.add(dir);
      const fm = frontMatter(path.join(root, dir, 'SKILL.md'));
      const s = { tool: 'shared', name: clip(fm.name || dir, 80) };
      if (fm.description) s.description = clip(fm.description, 300);
      skills.push(s);
    }
  }
}

// Project .mcp.json servers (Claude workers take them as mcp:<name>) and Freebuff's approved
// connectors. Names only: env, args, URLs and headers never leave main.
function projectScan(projectPath, freebuffMcpFile) {
  const plugins = [];
  if (projectPath) {
    let mine = [];
    try { const j = JSON.parse(fs.readFileSync(path.join(projectPath, '.cortex', 'installed-mcp.json'), 'utf8')); if (Array.isArray(j.servers)) mine = j.servers; } catch { /* none installed by Cortex */ }
    for (const n of listProjectMcp(projectPath)) plugins.push({ tool: 'claude', name: clip(n, 80), kind: 'mcp', scope: 'project', ...(mine.includes(n) ? { cortex: true } : {}) });
  }
  try { for (const c of findFreebuffConnectors({ file: freebuffMcpFile }).connectors) plugins.push({ tool: 'freebuff', name: clip(c.key, 80), kind: 'mcp' }); } catch { /* no Freebuff config */ }
  return plugins;
}

function memoryScan(claudeHome, projectPath) {
  if (!projectPath || typeof projectPath !== 'string') return { project: null, files: [], dir: null };
  const project = clip(path.basename(projectPath.replace(/[\\/]+$/, '')), 80) || null;
  const dir = path.join(claudeHome, 'projects', slugOf(projectPath), 'memory');
  const files = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !MEM_NAME.test(e.name)) continue;
      files.push({ name: e.name, bytes: fs.statSync(path.join(dir, e.name)).size });
    }
  } catch { /* no memory folder */ }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { project, files: files.slice(0, 200), dir };
}

/**
 * @param {{ claudeHome?: string, freebuffRoot?: string, antigravityRoot?: string, geminiConfig?: string,
 *   getProjectPath?: () => string | null, intervalMs?: number }} [opts]
 * @returns {Collector & { readMemory: (name: unknown) => Promise<{ text: string, truncated: boolean } | null> }}
 */
function inventory(opts) {
  const home = os.homedir();
  const {
    claudeHome = path.join(home, '.claude'),
    freebuffRoot = path.join(home, '.config', 'freebuff-desktop'),
    antigravityRoot = path.join(home, '.gemini', 'antigravity-cli'),
    geminiConfig = path.join(home, '.gemini', 'config', 'mcp_config.json'),
    freebuffMcpFile = path.join(home, '.freebuff', 'mcp.json'),
    getProjectPath = () => null,
    intervalMs = 60000,
  } = opts || {};
  let mem = { project: null, files: [], dir: null }; // dir stays in main, never emitted

  const projectPath = () => { try { return getProjectPath(); } catch { return null; } };

  function scan() {
    const skills = [], plugins = [], missing = [];
    const tools = [
      ['claude', () => claudeScan(claudeHome, skills, plugins)],
      ['freebuff', () => freebuffScan(freebuffRoot, skills)],
      ['antigravity', () => antigravityScan(antigravityRoot, geminiConfig, skills, plugins)],
    ];
    for (const [id, fn] of tools) { try { fn(); } catch { missing.push(id); } }
    sharedScan(path.dirname(claudeHome), skills);
    return { skills, plugins, missing };
  }

  let rescanNow = () => {};
  return {
    id: 'inventory',
    /** Full scan now, after an install or remove. */
    rescan() { rescanNow(); },
    // Only names listed in the last scan are readable; regex + lstat keep it to plain *.md files.
    async readMemory(name) {
      try {
        if (typeof name !== 'string' || !MEM_NAME.test(name) || !mem.dir) return null;
        if (!mem.files.some((f) => f.name === name)) return null;
        const file = path.join(mem.dir, name);
        if (!fs.lstatSync(file).isFile()) return null;
        const fd = fs.openSync(file, 'r');
        try {
          const buf = Buffer.alloc(MEM_CAP + 1);
          const n = fs.readSync(fd, buf, 0, MEM_CAP + 1, 0);
          return { text: buf.subarray(0, Math.min(n, MEM_CAP)).toString('utf8'), truncated: n > MEM_CAP };
        } finally { fs.closeSync(fd); }
      } catch { return null; }
    },
    async start(emit) {
      let stopped = false;
      let lastKey = null;
      let base = null;
      let lastFull = 0;
      let lastPath;

      function out(health, data) {
        if (stopped) return;
        const key = health + JSON.stringify(data);
        if (key === lastKey) return;
        lastKey = key;
        try { emit({ source: 'inventory', health, at: Date.now(), data }); } catch { /* emit must not break us */ }
      }

      function poll() {
        if (stopped) return;
        try {
          const p = projectPath();
          const full = !base || Date.now() - lastFull >= intervalMs;
          if (!full && p === lastPath) return;
          if (full) { base = scan(); lastFull = Date.now(); }
          lastPath = p;
          mem = memoryScan(claudeHome, p);
          const data = { ...base, plugins: base.plugins.concat(projectScan(p, freebuffMcpFile)), memory: { project: mem.project, files: mem.files } };
          out(base.missing.length === 3 ? 'no-data' : 'ok', data);
        } catch {
          out('degraded', { ...EMPTY, error: GENERIC_ERROR });
        }
      }

      rescanNow = () => { base = null; poll(); };
      poll();
      // cheap tick notices a project switch; the full scan still runs every intervalMs
      const timer = setInterval(poll, Math.min(intervalMs, 2000));
      timer.unref();
      return () => { stopped = true; clearInterval(timer); rescanNow = () => {}; };
    },
  };
}

module.exports = { inventory, slugOf, frontMatter, GENERIC_ERROR };
