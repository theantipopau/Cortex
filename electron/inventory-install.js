'use strict';
// Adds and removes skills (~/.claude/skills) and project MCP servers (.mcp.json).
// Only items Cortex installed can be removed: skills carry .cortex-installed.json,
// MCP servers are listed in <project>/.cortex/installed-mcp.json.
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { frontMatter, slugOf } = require('./collectors/inventory');
const { SAFE_KEY, SECRET_ENV, copyDef, placeholderVars } = require('./powers');

const MARKER = '.cortex-installed.json';
const TMP_PREFIX = '.cortex-tmp-';
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 5000;

// Git Bash puts GNU tar first on PATH, which cannot read zip; Windows' bsdtar can.
function systemTar(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'tar';
  const t = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(t) ? t : null;
}

const run = (execFile, cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true, timeout: 120000 }, (err) => (err ? reject(err) : resolve()));
});

// Every entry must be a plain file or dir inside root: no links (zip-slip, junction escapes).
function checkTree(root, maxFiles, maxBytes) {
  const realRoot = fs.realpathSync(root);
  let files = 0; let bytes = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir)) {
      const p = path.join(dir, e);
      const st = fs.lstatSync(p);
      const real = fs.realpathSync(p);
      if (st.isSymbolicLink() || (real !== realRoot && !real.startsWith(realRoot + path.sep))) throw new Error('Skill contains a link or a path outside its folder');
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) {
        files++; bytes += st.size;
        if (files > maxFiles || bytes > maxBytes) throw new Error('Skill is larger than 50 MB or 5000 files');
      } else throw new Error('Skill contains a link or a path outside its folder');
    }
  };
  walk(root);
}

// SKILL.md at the top or one folder down, as skillRoot accepts.
function hasSkill(tmp) {
  if (fs.existsSync(path.join(tmp, 'SKILL.md'))) return true;
  try { return fs.readdirSync(tmp, { withFileTypes: true }).some((e) => e.isDirectory() && fs.existsSync(path.join(tmp, e.name, 'SKILL.md'))); } catch { return false; }
}

function skillRoot(tmp) {
  if (fs.existsSync(path.join(tmp, 'SKILL.md'))) return tmp;
  const kids = fs.readdirSync(tmp, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(tmp, e.name, 'SKILL.md')));
  if (kids.length !== 1) throw new Error('No single SKILL.md found');
  return path.join(tmp, kids[0].name);
}

function createInstaller({
  claudeHome, getProjectPath = () => null, keyStore = null,
  execFile = childProcess.execFile, platform = process.platform,
  // true when the encrypted key file exists: an empty read then means "cannot decrypt", not "no keys"
  keyFileExists = () => false,
  maxFiles = MAX_FILES, maxBytes = MAX_BYTES,
  // A fresh git pack can be held for a moment (virus scan): on 30 Nov removing .git stopped halfway
  // and left two 175 MB temp folders. Retry instead of failing on the first EBUSY/EPERM.
  remove = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
} = {}) {
  const skillsDir = path.join(claudeHome, 'skills');
  // Earlier failed installs may have left temp folders behind; they are only ever ours to clear.
  const clearLeftovers = () => {
    let names = [];
    try { names = fs.readdirSync(skillsDir).filter((n) => n.startsWith(TMP_PREFIX)); } catch { return; }
    for (const n of names) { try { remove(path.join(skillsDir, n)); } catch { /* still held: try again next time */ } }
  };

  function classify(source) {
    const s = typeof source === 'string' ? source.trim() : '';
    if (/^https:\/\//i.test(s)) {
      let u;
      try { u = new URL(s); } catch { throw new Error('Choose a folder, a .zip or an https git URL'); }
      if (u.username || u.password || [...u.searchParams.keys()].some((k) => SECRET_ENV.test(k))) throw new Error('Git URL must not contain credentials');
      return { kind: 'git', url: s };
    }
    if (s && path.isAbsolute(s)) {
      if (/\.zip$/i.test(s) && fs.existsSync(s) && fs.statSync(s).isFile()) return { kind: 'zip', file: s };
      if (fs.existsSync(s) && fs.statSync(s).isDirectory()) return { kind: 'folder', dir: s };
    }
    throw new Error('Choose a folder, a .zip or an https git URL');
  }

  async function addSkill({ source } = {}) {
    const src = classify(source);
    fs.mkdirSync(skillsDir, { recursive: true });
    clearLeftovers();
    const tmp = path.join(skillsDir, TMP_PREFIX + crypto.randomBytes(4).toString('hex'));
    fs.mkdirSync(tmp);
    try {
      // check the source first: cpSync walks into junctions, which could loop or copy outside files
      if (src.kind === 'folder') { checkTree(src.dir, maxFiles, maxBytes); fs.cpSync(src.dir, tmp, { recursive: true }); }
      else if (src.kind === 'zip') {
        const tar = systemTar(platform);
        if (!tar) throw new Error('Windows tar.exe was not found; unzip the skill and add the folder');
        try { await run(execFile, tar, ['-xf', src.file, '-C', tmp]); } catch { throw new Error('Could not open the .zip'); }
      } else {
        try { await run(execFile, 'git', ['clone', '--depth', '1', '--', src.url, tmp]); } catch { throw new Error('git clone failed; check the URL and that git is installed'); }
        remove(path.join(tmp, '.git'));
      }
      // An MCP server repo pasted as a skill: say where it goes instead of "No single SKILL.md found".
      if (!hasSkill(tmp) && ['mcp.json', 'server.json', '.mcp.json'].some((f) => fs.existsSync(path.join(tmp, f)))) {
        throw new Error('This looks like an MCP server, not a skill (it has no SKILL.md): add it under Plugins, MCP servers');
      }
      checkTree(tmp, maxFiles, maxBytes);
      const root = skillRoot(tmp);
      const name = frontMatter(path.join(root, 'SKILL.md')).name || path.basename(root === tmp ? (src.dir || src.file || src.url).replace(/\.zip$/i, '').replace(/[\\/]+$/, '') : root);
      if (!SAFE_KEY.test(name)) throw new Error(`Skill name "${String(name).slice(0, 80)}" must be letters, digits, - or _`);
      const dest = path.join(skillsDir, name);
      if (fs.existsSync(dest)) throw new Error(`Skill "${name}" is already installed`);
      fs.writeFileSync(path.join(root, MARKER), JSON.stringify({ source: src.kind, at: Date.now(), ...(src.url ? { url: src.url } : {}) }));
      fs.renameSync(root, dest);
      return { name };
    } finally {
      // A failed cleanup must not replace the real error; the next install clears what is left.
      try { remove(tmp); } catch { /* cleared by clearLeftovers next time */ }
    }
  }

  function markedSkill(name) {
    if (typeof name !== 'string' || !SAFE_KEY.test(name)) return null;
    const dir = path.join(skillsDir, name);
    try { return fs.lstatSync(dir).isDirectory() && fs.lstatSync(path.join(dir, MARKER)).isFile() ? dir : null; } catch { return null; }
  }

  function removeSkill(name) {
    const dir = markedSkill(name);
    if (!dir) throw new Error(`Skill "${String(name).slice(0, 80)}" was not installed by Cortex`);
    fs.rmSync(dir, { recursive: true, force: true });
    return { name };
  }

  function installedSkills() {
    try { return fs.readdirSync(skillsDir).filter((n) => markedSkill(n)).sort(); } catch { return []; }
  }

  // ---- MCP servers ----

  const project = () => { try { return getProjectPath() || null; } catch { return null; } };
  const mcpFile = (p) => path.join(p, '.mcp.json');
  const listFile = (p) => path.join(p, '.cortex', 'installed-mcp.json');

  function readMcpJson(p) {
    let text;
    try { text = fs.readFileSync(mcpFile(p), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw new Error('.mcp.json could not be read'); }
    let j;
    try { j = text.trim() ? JSON.parse(text.replace(/^﻿/, '')) : {}; } catch { throw new Error('.mcp.json is not valid JSON; not overwriting it'); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('.mcp.json is not valid JSON; not overwriting it');
    return j;
  }
  const servers = (p) => { try { const s = readMcpJson(p).mcpServers; return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; } catch { return {}; } };
  // { servers: [names], hashes: { name: defHash at install } }: the hash tells Cortex's server from a hand-made one of the same name
  const readInstalled = (p) => {
    try {
      const j = JSON.parse(fs.readFileSync(listFile(p), 'utf8'));
      return { servers: Array.isArray(j.servers) ? j.servers.filter((n) => typeof n === 'string') : [], hashes: j.hashes && typeof j.hashes === 'object' ? j.hashes : {} };
    } catch { return { servers: [], hashes: {} }; }
  };
  const installedNames = (p) => readInstalled(p).servers;
  const writeInstalled = (p, list, hashes) => atomicWrite(listFile(p), JSON.stringify({ servers: list, hashes }, null, 2));

  // keyStore holds one encrypted JSON map: { "<slug>:<server>": { defHash, vars: { VAR: value } } }
  const readKeys = () => { try { const v = keyStore && keyStore.get(); return v && v.token ? JSON.parse(v.token) : {}; } catch { return {}; } };
  // before any write: an unreadable store must not be replaced by a map holding only the new key
  const readKeysForWrite = () => {
    const bad = 'Stored MCP keys could not be decrypted; start Cortex normally and try again';
    let v = null;
    try { v = keyStore && keyStore.get(); } catch { v = null; }
    if (!(v && v.token) && keyFileExists()) throw new Error(bad);
    try { return v && v.token ? JSON.parse(v.token) : {}; } catch { throw new Error(bad); }
  };
  const writeKeys = (map) => {
    if (!keyStore) throw new Error('Secure storage (OS encryption) is unavailable; the token was not saved.');
    keyStore.set(Object.keys(map).length ? { token: JSON.stringify(map) } : null);
  };
  const entryKey = (p, name) => `${slugOf(p)}:${name}`;

  function addMcp({ snippet, name, secrets = [], keys = {} } = {}) {
    const p = project();
    if (!p) throw new Error('Open a project first');
    const [server, raw] = parseSnippet(snippet, name);
    if (!SAFE_KEY.test(server) || RESERVED.test(server)) throw new Error('Server name must be letters, digits, - or _ and not unreal, blender or cortex');
    const def = JSON.parse(JSON.stringify(raw));
    const ticked = new Set(Array.isArray(secrets) ? secrets : []);
    const found = {};
    const typed = {};
    if (def.env && typeof def.env === 'object') {
      for (const [k, x] of Object.entries(def.env)) {
        const isPh = typeof x === 'string' && PLACEHOLDER.test(x);
        if (ticked.has(k) && !isPh) {
          const v = varName(k);
          if (typeof x === 'string' && x) found[v] = x;
          if (typeof keys[k] === 'string' && keys[k]) typed[v] = keys[k]; // the form keys typed values by env name
          def.env[k] = `\${${v}:-}`;
        } else if (!isPh && SECRET_ENV.test(k)) throw new Error(`Tick ${k.slice(0, 64)} as a secret or rename it`);
      }
    }
    if (def.headers && typeof def.headers === 'object') {
      for (const [h, x] of Object.entries(def.headers)) {
        if (!ticked.has(h) || (typeof x === 'string' && HEADER_PH.test(x))) continue;
        const v = varName(`${server}_${h}`);
        const m = /^Bearer\s+(.+)$/i.exec(String(x));
        if (m || x) found[v] = m ? m[1] : String(x);
        def.headers[h] = m ? `Bearer \${${v}:-}` : `\${${v}:-}`;
      }
    }
    if (Array.isArray(def.args) && def.args.some((a) => SECRET_ENV.test(String(a)))) throw new Error('Move the key into env or a header');
    if (typeof def.url === 'string') {
      let u;
      try { u = new URL(def.url); } catch { throw new Error('The server URL is not valid'); }
      if (u.username || u.password || [...u.searchParams.keys()].some((k) => SECRET_ENV.test(k))) throw new Error('Move the key into env or a header');
    }
    const lost = lostKey(def);
    if (lost) throw new Error(`This server would lose settings when a job starts: ${lost}`);
    const vars = placeholderVars(copyDef(def));
    const values = {};
    for (const v of vars) {
      const val = (typeof keys[v] === 'string' && keys[v]) || typed[v] || found[v];
      if (!val) throw new Error(`${v} needs a value`);
      if (README_PLACEHOLDER.test(val)) throw new Error(`${v} still holds the README's placeholder; type the real key`);
      if (!okValue(val)) throw new Error(`${v} must be 1 to 4096 characters on one line`);
      values[v] = val;
    }
    const j = readMcpJson(p);
    if (j.mcpServers !== undefined && (!j.mcpServers || typeof j.mcpServers !== 'object' || Array.isArray(j.mcpServers))) throw new Error('.mcp.json has an invalid mcpServers entry; not overwriting it');
    j.mcpServers = j.mcpServers || {};
    if (Object.prototype.hasOwnProperty.call(j.mcpServers, server)) throw new Error(`Server "${server}" already exists`);
    // keys first: if secure storage is unavailable nothing is written
    const ek = entryKey(p, server);
    let map = null;
    if (vars.length) { map = readKeysForWrite(); map[ek] = { defHash: hashDef(def), vars: values }; writeKeys(map); }
    j.mcpServers[server] = def;
    try { atomicWrite(mcpFile(p), JSON.stringify(j, null, 2)); } catch (e) {
      if (map) { delete map[ek]; try { writeKeys(map); } catch { /* best effort */ } }
      throw new Error('.mcp.json could not be written');
    }
    const inst = readInstalled(p);
    writeInstalled(p, inst.servers.includes(server) ? inst.servers : [...inst.servers, server], { ...inst.hashes, [server]: hashDef(def) });
    return { name: server, vars };
  }

  function removeMcp(name) {
    const p = project();
    if (!p) throw new Error('Open a project first');
    const inst = readInstalled(p);
    if (typeof name !== 'string' || !inst.servers.includes(name)) throw new Error(`Server "${String(name).slice(0, 64)}" was not added by Cortex`);
    const j = readMcpJson(p); // throws on a broken file before anything is deleted
    const cur = j.mcpServers && typeof j.mcpServers === 'object' ? j.mcpServers[name] : undefined;
    // changed since Cortex added it (maybe a hand-made server reusing the name): leave it in .mcp.json
    const kept = cur !== undefined && !!inst.hashes[name] && hashDef(cur) !== inst.hashes[name];
    const map = readKeys();
    if (map[entryKey(p, name)]) { delete map[entryKey(p, name)]; writeKeys(map); }
    if (cur !== undefined && !kept) { delete j.mcpServers[name]; atomicWrite(mcpFile(p), JSON.stringify(j, null, 2)); }
    const hashes = { ...inst.hashes }; delete hashes[name];
    writeInstalled(p, inst.servers.filter((n) => n !== name), hashes);
    return kept ? { name, kept: true } : { name };
  }

  // Per server: needed vars, the stored entry, and whether the def changed since install.
  function keyState(p, name, s = servers(p), map = readKeys()) {
    const raw = s[name];
    const def = raw ? copyDef(raw) : null;
    const vars = def ? placeholderVars(def) : [];
    const entry = map[entryKey(p, name)];
    return { vars, entry, stale: !!(entry && raw && entry.defHash !== hashDef(raw)) };
  }

  function setMcpKey({ server, var: v, value } = {}) {
    const p = project();
    if (!p) throw new Error('Open a project first');
    if (!okValue(value)) throw new Error('A key must be 1 to 4096 characters on one line');
    if (README_PLACEHOLDER.test(value)) throw new Error("That still looks like the README's placeholder; type the real key");
    const s = servers(p);
    const map = readKeysForWrite();
    const st = keyState(p, server, s, map);
    if (!st.vars.includes(v)) throw new Error(`${String(v).slice(0, 64)} is not a key this server uses`);
    if (st.stale) throw new Error(`MCP server "${server}" changed since it was installed; re-add it in Plugins`);
    const entry = st.entry || { defHash: hashDef(s[server]), vars: {} };
    entry.vars = { ...entry.vars, [v]: value };
    map[entryKey(p, server)] = entry;
    writeKeys(map);
    return { ok: true };
  }

  function mcpKeyEnv(projectPath, names = []) {
    const out = { env: {}, missing: [], stale: [], dupes: [] };
    if (!projectPath) return out;
    const s = servers(projectPath);
    const map = readKeys();
    const owner = {};
    for (const name of names) {
      const st = keyState(projectPath, name, s, map);
      if (!st.vars.length) continue;
      if (st.stale) { out.stale.push(name); continue; }
      for (const v of st.vars) {
        if (owner[v] && owner[v] !== name) { if (!out.dupes.includes(v)) out.dupes.push(v); continue; }
        const val = st.entry && st.entry.vars && st.entry.vars[v];
        if (!val) { out.missing.push(`${name}:${v}`); continue; }
        owner[v] = name;
        out.env[v] = val;
      }
    }
    return out;
  }

  const mcpKeyValues = (projectPath, names) => Object.values(mcpKeyEnv(projectPath, names).env);

  /** Cortex-installed servers plus any server that needs a key; values never leave. */
  function installedMcp() {
    const p = project();
    if (!p) return [];
    const s = servers(p);
    const map = readKeys();
    const mine = installedNames(p);
    return Object.keys(s).filter((n) => SAFE_KEY.test(n)).flatMap((name) => {
      const st = keyState(p, name, s, map);
      if (!mine.includes(name) && !st.vars.length) return [];
      return [{ name, vars: Object.fromEntries(st.vars.map((v) => [v, !!(st.entry && st.entry.vars && st.entry.vars[v])])), stale: st.stale }];
    });
  }

  return { addSkill, removeSkill, installedSkills, addMcp, removeMcp, setMcpKey, mcpKeyEnv, mcpKeyValues, installedMcp };
}

const RESERVED = /unreal|blender|cortex/i;
const PLACEHOLDER = /^\$\{[A-Z][A-Z0-9_]{0,63}(?::-)?\}$/;
const HEADER_PH = /^(?:Bearer )?\$\{[A-Z][A-Z0-9_]{0,63}(?::-)?\}$/;
// "<YOUR_TOKEN>", "YOUR_API_KEY", "your-token-here", "xxxx": a README value, not a key
const README_PLACEHOLDER = /^<.*>$|\byour[-_ ]|^x{4,}$|replace[-_ ]?me/i;
const varName = (s) => String(s).toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^[^A-Z]+/, '').slice(0, 64) || 'MCP_KEY';
const okValue = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 4096 && !/[\r\n]/.test(v);

const sortDeep = (v) => (Array.isArray(v) ? v.map(sortDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])])) : v);
const hashDef = (def) => crypto.createHash('sha256').update(JSON.stringify(sortDeep(def))).digest('hex');

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

const isDef = (o) => !!o && typeof o === 'object' && !Array.isArray(o) && (typeof o.command === 'string' || typeof o.url === 'string');
function parseSnippet(snippet, name) {
  let j;
  try { j = JSON.parse(String(snippet || '')); } catch { throw new Error("Paste one MCP server's JSON"); }
  const one = (o) => { const k = o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : []; return k.length === 1 && isDef(o[k[0]]) ? [k[0], o[k[0]]] : null; };
  if (j && j.mcpServers) { const r = one(j.mcpServers); if (r) return r; throw new Error("Paste one MCP server's JSON"); }
  if (isDef(j)) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Give the server a name');
    return [name.trim(), j];
  }
  const r = one(j);
  if (r) return r;
  throw new Error("Paste one MCP server's JSON");
}

// First top-level field copyDef would drop or change, so a job would not get what was written.
function lostKey(def) {
  const c = copyDef(def);
  if (!c) return def.command !== undefined ? 'command' : 'url';
  for (const k of Object.keys(def)) {
    if (k === 'type' && (def.command ? def.type === 'stdio' : def.type === (c.type === 'sse' ? 'sse' : 'http'))) continue;
    if (k === 'url' && c.url === new URL(def.url).href) continue;
    if (JSON.stringify(sortDeep(def[k])) !== JSON.stringify(sortDeep(c[k]))) return k;
  }
  return null;
}

module.exports = { createInstaller, systemTar, MARKER };
