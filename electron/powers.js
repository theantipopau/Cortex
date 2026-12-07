'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { API_WORKER_IDS } = require('./api-workers');

const POWERS = ['blender', 'unreal', 'shell', 'capture', 'image'];
// powers each worker can take; codex shell is implicit in its own workspace-write sandbox.
// Only claude-sonnet takes blender and unreal: one dedicated editor agent, one job per editor seat.
const WORKER_POWERS = {
  'claude-sonnet': POWERS, 'claude-haiku': ['shell', 'capture', 'image'],
  codex: ['shell', 'capture', 'image'],
  antigravity: ['capture', 'image'], freebuff: ['shell', 'capture', 'image'],
  copilot: ['capture', 'image'],
  // API workers (Groq, Z.AI, ...) read pasted text only: no powers.
  ...Object.fromEntries(API_WORKER_IDS.map((id) => [id, []])),
};
const workerPowers = (id) => WORKER_POWERS[id] || ['capture', 'image'];
const MCP_POWER_WORKERS = ['claude-sonnet', 'claude-haiku'];

function validatePowers(worker, powers) {
  if (powers === undefined || powers === null) return [];
  if (!Array.isArray(powers)) throw new Error('powers must be an array');
  const out = [];
  for (const p of powers) {
    // mcp:<name>: one server from the project .mcp.json, Claude workers only (15 Nov).
    if (typeof p === 'string' && p.startsWith('mcp:')) {
      if (!MCP_POWER_WORKERS.includes(worker)) throw new Error(`${worker} does not support MCP powers (Claude Sonnet and Haiku do)`);
      if (!SAFE_KEY.test(p.slice(4)) || /unreal|blender|cortex/i.test(p.slice(4))) throw new Error(`invalid MCP power "${p}": use mcp:<server name from .mcp.json>; unreal and blender have their own powers`);
      if (!out.includes(p)) out.push(p);
      continue;
    }
    if (!POWERS.includes(p)) throw new Error(`unknown power "${p}" (valid: ${POWERS.join(', ')}, or mcp:<server> from .mcp.json)`);
    if (!workerPowers(worker).includes(p)) throw new Error(`${worker} does not support the ${p} power`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

// entries become Bash(<cmd>:*) rules: no shell metacharacters, parens or control chars
const BAD_CMD = /[;|&`$()<>\r\n\0]/;
// the file lives in the (maybe hostile) project: no bare interpreters or git, which would grant arbitrary code or git writes
const BAD_FIRST = /^(git|node|nodejs|python\d*|py|pwsh|powershell|cmd|bash|sh|wsl|curl|wget|npx|deno|bun|ruby|perl|php|certutil|rundll32|regsvr32|mshta|cscript|wscript)(\.exe)?$/i;
function allowedCommandsFile(projectPath) {
  return path.join(String(projectPath || ''), '.cortex', 'allowed-commands.json');
}

const MAX_COMMANDS = 50;

// Same rules for the shell-power allow-list and the Settings editor. Rejections
// are returned so the editor can say why an entry was not saved.
function inspectCommands(list) {
  if (!Array.isArray(list)) return { commands: [], rejected: [{ index: -1, command: '', reason: 'expected a JSON array of command strings' }], truncated: false };
  const commands = [];
  const rejected = [];
  let truncated = false;
  list.forEach((raw, index) => {
    if (typeof raw !== 'string') { rejected.push({ index, command: String(raw).slice(0, 200), reason: 'not a string' }); return; }
    const c = raw.trim();
    if (!c) return;
    if (c.length > 200) { rejected.push({ index, command: c.slice(0, 200), reason: 'longer than 200 characters' }); return; }
    if (BAD_CMD.test(c)) { rejected.push({ index, command: c, reason: 'contains a shell metacharacter' }); return; }
    if (BAD_FIRST.test(c.split(/\s+/)[0])) { rejected.push({ index, command: c, reason: 'starts with a blocked interpreter or bare git' }); return; }
    if (commands.length >= MAX_COMMANDS) { truncated = true; return; }
    commands.push(c);
  });
  return { commands, rejected, truncated };
}

function sanitizeCommands(list) {
  return inspectCommands(list).commands;
}

function commandToken(command) {
  const s = String(command || '').trim();
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1);
    if (end > 1) return s.slice(1, end);
  }
  return s.split(/\s+/)[0].replace(/^"|"$/g, '');
}

// Resolve the executable named first in an entry: project-relative paths first,
// then PATH for bare commands such as git and npm. Used only for the Settings badge.
function resolveEntryFile(projectPath, command, { exists = fs.existsSync, env = process.env, platform = process.platform } = {}) {
  const token = commandToken(command);
  if (!token) return null;
  const win = platform === 'win32';
  const absolute = win ? path.win32.isAbsolute(token) : path.isAbsolute(token);
  const candidate = absolute ? token : win ? path.win32.join(String(projectPath || ''), token) : path.join(String(projectPath || ''), token);
  if (exists(candidate)) return candidate;
  if (/[\\/]/.test(token)) return null;
  const sep = win ? ';' : ':';
  const exts = win && !/\.[a-z0-9]+$/i.test(token) ? ['', '.exe', '.cmd', '.bat', '.com'] : [''];
  for (const dir of String(env.PATH || env.Path || '').split(sep).filter(Boolean)) {
    for (const ext of exts) {
      const file = path.join(dir, token + ext);
      try { if (exists(file)) return file; } catch { /* keep looking */ }
    }
  }
  return null;
}

// JSON.parse reports a position but not a friendly line/column in every Node
// version. Derive it so a hand-edited Windows path points at the broken line.
function jsonErrorLocation(text, e) {
  const message = e && e.message ? String(e.message) : 'invalid JSON';
  if (/line \d+/i.test(message)) return message;
  const m = /position\s+(\d+)/i.exec(message);
  if (!m) return message;
  const pos = Math.min(Math.max(0, Number(m[1])), text.length);
  const before = text.slice(0, pos);
  const line = before.split('\n').length;
  const column = pos - before.lastIndexOf('\n');
  return `${message} (line ${line}, column ${column})`;
}

/** How run_command compares a request with an allow-list entry: case, slashes and spaces do not count. */
const normCommand = (s) => String(s || '').trim().replace(/\\/g, '/').replace(/\s+/g, ' ').toLowerCase();

const MAX_APPROVED_PROJECTS = 50;

/**
 * 3.1.6: the commands the user approved in Settings, per project, in store { [projectPath]: string[] }.
 * get(root) is undefined while the project has no record yet. The newest 50 projects are kept.
 */
function createApprovedCommands(store) {
  const all = () => { const v = store.get(); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  return {
    get: (root) => (Array.isArray(all()[root]) ? all()[root] : undefined),
    set(root, list) {
      const next = { ...all() };
      delete next[root]; // re-added last, so it counts as the newest
      next[root] = [...list];
      const keys = Object.keys(next);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_APPROVED_PROJECTS))) delete next[k];
      store.set(next);
    },
  };
}

/**
 * Why the shell power is limited: a missing or empty project allow-list is a visible blocker.
 * approved: the list approved in Settings; unapproved lists file entries not in it ([] while undefined).
 */
function allowedCommandsStatus(projectPath, { exists: existsFn = fs.existsSync, env = process.env, platform = process.platform, approved } = {}) {
  const file = allowedCommandsFile(projectPath);
  let exists = false;
  let error = null;
  let check = { commands: [], rejected: [], truncated: false };
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
    exists = true;
    try {
      const list = JSON.parse(text);
      if (!Array.isArray(list)) error = 'expected a JSON array of command strings';
      else check = inspectCommands(list);
    } catch (e) {
      error = jsonErrorLocation(text, e);
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') { exists = true; error = jsonErrorLocation(text, e); }
  }
  const commands = check.commands;
  const entries = commands.map((command) => {
    const resolved = resolveEntryFile(projectPath, command, { exists: existsFn, env, platform });
    return { command, file: resolved, resolves: !!resolved };
  });
  const hint = !exists
    ? 'shell limited to git reads: no allowed-commands.json'
    : !commands.length
      ? `shell limited to git reads: ${error || 'allowed-commands.json has no usable commands'}`
      : null;
  const ok = new Set((approved || []).map(normCommand));
  const unapproved = approved ? commands.filter((c) => !ok.has(normCommand(c))) : [];
  return { file, exists, commands, entries, rejected: check.rejected, truncated: check.truncated, error, limited: !!hint, hint, unapproved };
}

function loadAllowedCommands(projectPath) {
  return allowedCommandsStatus(projectPath).commands;
}

function writeAllowedCommands(projectPath, list) {
  const file = allowedCommandsFile(projectPath);
  const check = inspectCommands(list);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(check.commands, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { ...allowedCommandsStatus(projectPath), rejected: check.rejected, truncated: check.truncated };
}

const SECRET_ENV = /key|token|secret|pass|auth/i;
// wider net for the install form's pre-ticked "secret" boxes only
const SECRET_HINT = /key|token|secret|pass|auth|pat|credential/i;
// ${VAR} or ${VAR:-}: Claude Code expands it from the job's env, so the def itself carries no
// secret. Only an EMPTY default is allowed: a default value could be a literal key.
const PLACEHOLDER = /^\$\{([A-Z][A-Z0-9_]{0,63})(?::-)?\}$/;
const HEADER_PLACEHOLDER = /^(?:Bearer )?\$\{([A-Z][A-Z0-9_]{0,63})(?::-)?\}$/;
// copy only what is needed to start the server; env keeps non-secret names only (secrets are omitted, never read through)
function copyDef(v) {
  if (!v || typeof v !== 'object') return null;
  let def;
  if (typeof v.command === 'string' && v.command) {
    def = { command: v.command, args: Array.isArray(v.args) ? v.args.map(String) : [] };
    if (def.args.some((a) => SECRET_ENV.test(a))) return null; // a secret passed as an argument must not be written to the job config
  } else if (typeof v.url === 'string' && v.url) {
    let u;
    try { u = new URL(v.url); } catch { return null; }
    u.search = ''; u.hash = ''; u.username = ''; u.password = ''; // headers and query (maybe a key) dropped
    def = { type: v.type === 'sse' ? 'sse' : 'http', url: u.href };
    // headers survive only when every value is a placeholder; a literal header may be a key
    const h = v.headers && typeof v.headers === 'object' && !Array.isArray(v.headers) ? Object.entries(v.headers) : [];
    if (h.length && h.every(([, x]) => typeof x === 'string' && HEADER_PLACEHOLDER.test(x))) def.headers = Object.fromEntries(h);
  } else return null;
  if (def.command && v.env && typeof v.env === 'object') {
    const env = Object.fromEntries(Object.entries(v.env).filter(([k, x]) => !SECRET_ENV.test(k) || (typeof x === 'string' && PLACEHOLDER.test(x))));
    if (Object.keys(env).length) def.env = env;
  }
  return def;
}

/** Sorted unique ${VAR} names a def needs from the job env. */
function placeholderVars(def) {
  const out = new Set();
  for (const o of [def && def.env, def && def.headers]) {
    if (!o || typeof o !== 'object') continue;
    for (const x of Object.values(o)) { const m = typeof x === 'string' && HEADER_PLACEHOLDER.exec(x); if (m) out.add(m[1]); }
  }
  return [...out].sort();
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Claude Desktop has shipped a config that is a valid JSON object followed by
// an appended mcpServers fragment (and sometimes one extra closing brace).
// Reading the balanced top-level objects lets Cortex reuse the definitions the
// user actually wrote without rewriting their config. This is only used for
// trusted user config, never for a project-provided file.
function readTrustedJsonObjects(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { docs: [], exists: false, invalid: false, recovered: false, warning: null }; }
  try { return { docs: [JSON.parse(text)], exists: true, invalid: false, recovered: false, warning: null }; } catch { /* try fragments */ }
  const recoveryWarning = `Recovered connector definitions from a malformed Claude config: ${file}. Claude Desktop may not load this file; Cortex did not rewrite it.`;
  const docs = [];
  let depth = 0, start = -1, inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth += 1; continue; }
    if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try { docs.push(JSON.parse(text.slice(start, i + 1))); } catch { /* ignore this fragment */ }
        start = -1;
      }
    }
  }
  if (docs.length) return { docs, exists: true, invalid: false, recovered: true, warning: recoveryWarning };
  // Claude Desktop also appends a bare {"mcpServers": {...}} block without a
  // comma before it, so the outer object cannot parse. Extract only that value;
  // the user's file is never rewritten or normalized.
  const fragments = [];
  const key = /"mcpServers"\s*:/g;
  let match;
  while ((match = key.exec(text))) {
    let i = key.lastIndex;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text[i] !== '{') continue;
    let d = 0, s = -1, str = false, esc = false;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (str) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') str = false;
        continue;
      }
      if (ch === '"') { str = true; continue; }
      if (ch === '{') { if (d === 0) s = j; d += 1; continue; }
      if (ch === '}' && d > 0) {
        d -= 1;
        if (d === 0 && s >= 0) {
          try { fragments.push({ mcpServers: JSON.parse(text.slice(s, j + 1)) }); } catch { /* malformed value */ }
          break;
        }
      }
    }
  }
  return fragments.length
    ? { docs: fragments, exists: true, invalid: false, recovered: true, warning: recoveryWarning }
    : { docs: [], exists: true, invalid: true, recovered: false, warning: null };
}
const matchKey = (servers, re) => (servers && typeof servers === 'object' ? Object.keys(servers).find((k) => re.test(k)) : undefined);

function defaultBlenderFiles() {
  const home = os.homedir();
  const files = [path.join(home, '.claude.json'), path.join(home, '.claude', 'settings.json')];
  if (process.env.APPDATA) files.push(path.join(process.env.APPDATA, 'Claude', 'claude_desktop_config.json'));
  // Claude Desktop moved its live data out of Roaming on Windows. Its config
  // directory is a generated profile id, so locate the profile(s) explicitly
  // rather than hardcoding one installation. Both locations are checked so a
  // future move back to Roaming keeps working.
  const local = process.env.LOCALAPPDATA;
  if (local) {
    try {
      for (const entry of fs.readdirSync(path.join(local, 'Claude-Data'), { withFileTypes: true })) {
        if (entry.isDirectory()) files.push(path.join(local, 'Claude-Data', entry.name, 'claude_desktop_config.json'));
      }
    } catch { /* no Claude Desktop data */ }
  }
  return files;
}

// Registration state for Blender: configured, missing, invalid, or ambiguous.
// The command and args are copied only; env values that look secret are never
// read through. A recovered malformed file carries a warning so callers cannot
// imply that Claude Desktop itself can load the file.
function findBlenderRegistration({ files = defaultBlenderFiles() } = {}) {
  let sawFile = false;
  let invalid = null;
  const found = [];
  const warnings = [];
  for (const f of files) {
    const read = readTrustedJsonObjects(f);
    if (!read.exists) continue;
    sawFile = true;
    if (read.invalid) { invalid = invalid || `Claude config is not valid JSON: ${f}`; continue; }
    if (read.warning) warnings.push(read.warning);
    for (const j of read.docs) {
      const scopes = [
        { scope: 'user', servers: j.mcpServers },
        ...Object.entries(j.projects || {}).map(([scope, p]) => ({ scope, servers: p && p.mcpServers })),
      ];
      for (const { scope, servers } of scopes) {
        if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue;
        for (const k of Object.keys(servers).filter((name) => /blender/i.test(name))) {
          found.push({ key: k, def: copyDef(servers[k]), file: f, scope, warning: read.warning || null });
        }
      }
    }
  }
  if (!found.length) {
    if (invalid) return { state: 'invalid', reason: invalid };
    return {
      state: 'missing',
      reason: sawFile
        ? 'No Blender MCP server in the Claude config files'
        : 'No Claude config file with a Blender MCP server',
    };
  }
  const invalidFound = found.find((candidate) => !candidate.def);
  const signatures = new Set(found.map((candidate) => candidate.def ? JSON.stringify(candidate.def) : `invalid:${candidate.key}`));
  if (found.length > 1 && (invalidFound || signatures.size > 1)) {
    return {
      state: 'ambiguous',
      reason: 'Multiple conflicting Blender MCP definitions were found; Cortex will not choose one. Keep one usable definition.',
      file: invalidFound ? invalidFound.file : found[0].file,
      warning: warnings[0] || null,
    };
  }
  const chosen = found[0];
  if (!chosen.def) return { state: 'invalid', reason: `Blender MCP server has no usable command or URL: ${chosen.file}` };
  const warning = chosen.warning || warnings[0] || null;
  return { state: 'configured', def: chosen.def, key: chosen.key, file: chosen.file, ...(warning ? { warning } : {}) };
}

// { command, args } of the first configured Blender server, or null.
function findBlenderMcp(opts = {}) {
  const r = findBlenderRegistration(opts);
  return r.state === 'configured' ? r.def : null;
}

const SAFE_KEY = /^[A-Za-z0-9_-]{1,64}$/; // keys go into the comma-separated --allowedTools list
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
// { key, def } from <project>/.mcp.json, or null. The project file may be hostile, so only a loopback
// http/sse server is accepted: a command server there would run arbitrary code.
/**
 * Extra MCP servers in the project .mcp.json that a job may get as mcp:<name> (unreal, blender and
 * cortex excluded; they have their own powers). Secrets are never copied: copyDef drops secret-looking
 * env names and URL query/credentials, so a token must come from the user's environment.
 */
function listProjectMcp(projectPath) {
  if (!projectPath) return [];
  let j;
  try { j = JSON.parse(fs.readFileSync(path.join(String(projectPath), '.mcp.json'), 'utf8')); } catch { return []; }
  const s = j && j.mcpServers;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [];
  return Object.keys(s).filter((k) => SAFE_KEY.test(k) && !/unreal|blender|cortex/i.test(k) && copyDef(s[k])).sort();
}

function findProjectMcp(projectPath, name) {
  if (!listProjectMcp(projectPath).includes(name)) return null;
  try { return copyDef(JSON.parse(fs.readFileSync(path.join(String(projectPath), '.mcp.json'), 'utf8')).mcpServers[name]); } catch { return null; }
}

function findUnrealRegistration(projectPath) {
  if (!projectPath) {
    return { state: 'missing', reason: 'No project loaded; Unreal MCP is configured in a project .mcp.json' };
  }
  const file = path.join(String(projectPath), '.mcp.json');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return { state: 'missing', reason: e && e.code === 'ENOENT' ? `No .mcp.json in ${projectPath}` : `Unreal MCP config could not be read: ${file}` };
  }
  let j;
  try { j = JSON.parse(text); } catch (e) { return { state: 'invalid', reason: `Invalid .mcp.json: ${jsonErrorLocation(text, e)}` }; }
  const s = j && j.mcpServers;
  const keys = s && typeof s === 'object' && !Array.isArray(s) ? Object.keys(s).filter((name) => /unreal/i.test(name)) : [];
  if (!keys.length) return { state: 'missing', reason: 'No Unreal MCP server in .mcp.json' };
  if (keys.length > 1) return { state: 'ambiguous', reason: 'Multiple Unreal MCP definitions were found in .mcp.json; Cortex will not choose one.' };
  const k = keys[0];
  if (!SAFE_KEY.test(k)) return { state: 'invalid', reason: 'The Unreal MCP server name is not a safe tool name' };
  const def = copyDef(s[k]);
  if (!def) return { state: 'invalid', reason: 'The Unreal MCP server has no usable command or URL' };
  if (!def.url) return { state: 'invalid', reason: 'The project Unreal connector must be a loopback HTTP/SSE server' };
  if (!LOOPBACK.has(new URL(def.url).hostname)) return { state: 'invalid', reason: 'The Unreal MCP server is not loopback' };
  return { state: 'configured', key: k, def, file };
}

// { key, def } from <project>/.mcp.json, or null.
function findUnrealMcp(projectPath) {
  const r = findUnrealRegistration(projectPath);
  return r.state === 'configured' ? { key: r.key, def: r.def } : null;
}

// Freebuff's own approved MCP registry. It deliberately stores only connector
// names/tools and approval hashes; the transport is owned by Freebuff, so this
// is the correct source for Freebuff diagnostics (never a Claude config).
function defaultFreebuffMcpFile() {
  return path.join(os.homedir(), '.freebuff', 'mcp.json');
}

function findFreebuffConnectors({ file = defaultFreebuffMcpFile() } = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return { state: 'missing', reason: e && e.code === 'ENOENT' ? `No Freebuff MCP config at ${file}` : `Freebuff MCP config could not be read: ${file}`, connectors: [] };
  }
  let j;
  try { j = JSON.parse(text); } catch (e) { return { state: 'invalid', reason: `Invalid Freebuff MCP config: ${e.message}`, connectors: [] }; }
  const servers = j && j.servers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    return { state: 'invalid', reason: 'Freebuff MCP config has no servers object', connectors: [] };
  }
  const connectors = [];
  for (const [id, v] of Object.entries(servers)) {
    if (!v || typeof v !== 'object' || v.enabled === false) continue;
    const configKey = typeof v.configKey === 'string' && v.configKey.trim() ? v.configKey.trim() : id;
    const tools = Array.isArray(v.allowedTools) ? v.allowedTools.filter((t) => typeof t === 'string') : [];
    connectors.push({ key: id, configKey, tools, source: file });
  }
  return { state: connectors.length ? 'configured' : 'missing', reason: connectors.length ? '' : 'Freebuff has no enabled MCP connectors', connectors, file };
}

const GIT_READ = ['git status', 'git diff', 'git log'];
const SHELL_DENY = ['git -C', 'git -c', 'git --git-dir', 'git --work-tree', 'git diff --output', 'git commit', 'git push', 'git reset', 'git checkout', 'rm', 'del', 'rmdir', 'Remove-Item', 'move', 'mv'];

// Claude flags after the fixed ones (-p, --model, --effort, --output-format, --verbose, --permission-mode).
// Rule syntax: Bash(prefix:*) is Claude Code's prefix-match rule (same as the newer "Bash(prefix *)").
const ALLOW_LIST_PATH = '.cortex/allowed-commands.json';

/** Project-relative files an allowed command names. Options such as -script=x count. */
function commandPaths(commands = []) {
  const found = new Set();
  for (const command of commands) {
    for (const token of String(command).split(/\s+/)) {
      const p = token.replace(/^-[^=]*=/, '').replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (p.includes('/') && !/^([A-Za-z]:|\/|\.\.)/.test(p)) found.add(p);
    }
  }
  return [...found];
}

// a worker that rewrote these could hand a stored MCP key to another command
const MCP_INSTALL_PATHS = ['.mcp.json', '.cortex/installed-mcp.json'];
/** Files no worker may change: they decide what shell jobs can run. */
function protectedPaths(commands = []) {
  return [ALLOW_LIST_PATH, ...MCP_INSTALL_PATHS, ...commandPaths(commands)];
}

function claudePowerArgs({ mode, powers = [], allowedCommands = [], mcpConfigPath, mcpKeys = [] }) {
  const has = (p) => powers.includes(p);
  if (mcpKeys.some((k) => !SAFE_KEY.test(k))) throw new Error('invalid MCP server name');
  const tools = mode === 'edit' ? ['Read', 'Edit', 'Write', 'MultiEdit', 'Glob', 'Grep'] : ['Read', 'Glob', 'Grep'];
  const allowed = [...tools];
  const denied = (mode === 'edit' ? [] : ['Edit', 'Write', 'MultiEdit']).concat(['Bash', 'NotebookEdit', 'PowerShell', 'Task', 'Agent', 'WebFetch', 'WebSearch']);
  if (has('capture') || has('image')) allowed.push('Read(.cortex/**)');
  const toolList = [...tools];
  if (has('shell')) {
    toolList.push('Bash');
    allowed.push(...GIT_READ.concat(allowedCommands).map((c) => `Bash(${c}:*)`));
    denied.splice(denied.indexOf('Bash'), 1, ...SHELL_DENY.map((c) => `Bash(${c}:*)`));
  }
  // ponytail: only the named files. A build still runs project code, so edit plus
  // shell cannot be fully contained; use read mode when a shell job changes no source.
  if (mode === 'edit') for (const p of protectedPaths(has('shell') ? allowedCommands : [])) denied.push(`Edit(${p})`); // Edit rules cover every file-editing tool
  const args = ['--tools', toolList.join(','), '--allowedTools', allowed.concat(mcpKeys.map((k) => `mcp__${k}__*`)).join(','), '--disallowedTools', denied.join(','),
    '--setting-sources', 'user', // project .claude settings and hooks (maybe hostile) must not load
    '--strict-mcp-config'];
  if (mcpConfigPath && mcpKeys.length) args.push('--mcp-config', mcpConfigPath);
  return args;
}

module.exports = { normCommand, createApprovedCommands, copyDef, placeholderVars, SAFE_KEY, SECRET_ENV, SECRET_HINT, MCP_INSTALL_PATHS, POWERS, MCP_POWER_WORKERS, listProjectMcp, findProjectMcp, workerPowers, validatePowers, loadAllowedCommands, allowedCommandsStatus, writeAllowedCommands, sanitizeCommands, inspectCommands, commandPaths, protectedPaths, findBlenderMcp, findBlenderRegistration, findUnrealMcp, findUnrealRegistration, findFreebuffConnectors, claudePowerArgs };
