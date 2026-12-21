'use strict';
const { execFile: nodeExecFile } = require('node:child_process');
const { launchSpec } = require('./launch');

const TIMEOUT = 30000;
const START_DELAY = 60000;
const EVERY = 6 * 3600000;

// Every package is a constant, and so is every update command: an id from the
// renderer is only ever used to look one of these up.
const NPM_PACKAGE = {
  freebuff: 'freebuff',
  'freebuff-mcp': 'freebuff-mcp',
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  copilot: '@github/copilot',
  gemini: '@google/gemini-cli',
};
// WinGet is the package manager for this install, so an install it owns is
// updated through it; a native install uses the CLI's own updater.
const WINGET_ID = { claude: 'Anthropic.ClaudeCode', copilot: 'GitHub.Copilot' };
// The Claude Code CLI is installed by install.ps1 on most machines, so its own
// updater is the default; WinGet only owns the copies it placed itself.
const NATIVE_UPDATE = { claude: 'update', codex: 'update', copilot: 'update', agy: 'update' };
const HELP_UPDATER = { claude: /\b(?:update|upgrade)\b/i, codex: /\bupdate\b/i, copilot: /\bupdate\b/i, agy: /\bupdate\b/i };

const IDS = ['freebuff', 'freebuff-mcp', 'claude', 'codex', 'copilot', 'agy', 'gemini'];
// Gemini CLI is no longer offered to personal accounts; it is listed, never updated.
const CLAUDE_MODELS_NEED = '2.1.354';
const SHOW_ONLY = new Set(['gemini']);
const WORKER_CLI = {
  freebuff: ['freebuff', 'freebuff-mcp'],
  'claude-sonnet': ['claude'],
  'claude-haiku': ['claude'],
  codex: ['codex'],
  copilot: ['copilot'],
  antigravity: ['agy'],
};

/** first x.y.z (with an optional prerelease) in a string, or null */
const semver = (s) => {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(String(s || ''));
  return m ? m[1] : null;
};
/** numeric compare of x.y.z[:prerelease]: -1, 0, 1 */
function compareVersions(a, b) {
  const parse = (v) => String(v).split('-')[0].split('.').map(Number);
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

const tail = (s, n = 2000) => String(s || '').slice(-n);

function createCliUpdates({
  execFile = nodeExecFile,
  launch = launchSpec,
  runner = null,
  platform = process.platform,
  setTimer = setTimeout,
  setEvery = setInterval,
  clear = clearTimeout,
  clearEvery = clearInterval,
} = {}) {
  let state = IDS.map((id) => empty(id));
  let updating = null;
  let timers = [];
  // The last detection is kept so update() runs the command that matches the
  // install it actually found, never a guess.
  const detected = new Map();

  function empty(id) {
    return {
      id,
      installed: null,
      latest: null,
      updatable: false,
      updateAvailable: false,
      source: null,
      path: null,
      note: null,
    };
  }

  const run = (cmd, args) => new Promise((res, rej) => {
    const spec = launch(cmd, args, { platform });
    execFile(spec.command, spec.args, { timeout: TIMEOUT, windowsHide: true, maxBuffer: 4 << 20, ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) }, (err, stdout, stderr) => {
      if (err) rej(Object.assign(err, { out: `${stdout || ''}${stderr || ''}` }));
      else res(String(stdout || ''));
    });
  });

  const npm = (args) => run('npm', args);

  async function where(name) {
    try {
      const out = platform === 'win32' ? await run('where.exe', [name]) : await run('which', ['-a', name]);
      return String(out).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  /** Best executable first: prefer .exe, and never the VS Code Copilot shim. */
  function pick(id, paths) {
    const usable = paths.filter((p) => !(id === 'copilot' && /copilot-shim/i.test(p)));
    const score = (p) => (/\.exe$/i.test(p) ? 2 : 0) + (id === 'copilot' && /GitHubCopilotCLI/i.test(p) ? 3 : 0);
    return usable.sort((a, b) => score(b) - score(a))[0] || null;
  }

  function sourceOf(p) {
    if (!p) return null;
    if (/[\\/]WinGet[\\/]Packages[\\/]/i.test(p)) return 'winget';
    if (/[\\/]AppData[\\/]Roaming[\\/]npm[\\/]/i.test(p)) return 'npm';
    if (/[\\/]node_modules[\\/]/i.test(p)) return 'npm';
    if (/copilot-shim/i.test(p)) return 'vscode-shim';
    return 'native';
  }

  async function versionOf(exe) {
    try { return semver(await run(exe, ['--version'])); } catch { return null; }
  }

  async function helpAllowsUpdate(id, exe) {
    const re = HELP_UPDATER[id];
    if (!re || !exe) return false;
    try { return re.test(await run(exe, ['--help'])); } catch { return false; }
  }

  async function npmInstalled(pkg) {
    try {
      const ls = JSON.parse(await npm(['ls', '-g', '--depth=0', '--json']));
      return semver(ls && ls.dependencies && ls.dependencies[pkg] && ls.dependencies[pkg].version);
    } catch { return null; }
  }

  async function npmLatest(pkg) {
    try { return semver(await npm(['view', pkg, 'version'])); } catch { return null; }
  }

  async function agyModels(exe) {
    try {
      const out = await run(exe, ['models']);
      return String(out).split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/^fetching/i.test(line))
        .map((line) => (line.split(/\s+/)[0] || ''))
        .filter((id) => /^[a-z0-9][a-z0-9._-]*$/i.test(id));
    } catch { return []; }
  }

  async function agyLatest(exe) {
    try { return semver(await run(exe, ['changelog'])); } catch { return null; }
  }

  async function probe(id) {
    const entry = empty(id);
    // freebuff-mcp is npm-only: it has no install to find on disk.
    if (id === 'freebuff-mcp') {
      const [installed, latest] = await Promise.all([npmInstalled(NPM_PACKAGE[id]), npmLatest(NPM_PACKAGE[id])]);
      entry.installed = installed;
      entry.latest = latest;
      entry.updatable = !!installed;
      entry.source = 'npm';
      entry.updateAvailable = !!(installed && latest && compareVersions(installed, latest) < 0);
      return entry;
    }
    const exe = pick(id, await where(id));
    if (!exe) return entry;
    entry.path = exe;
    entry.source = sourceOf(exe);

    if (id === 'freebuff') {
      // The npm package is a launcher that downloads the real program. The
      // program's own version is the CLI version; the launcher version only
      // explains an npm refresh, so both are reported.
      const [program, launcher, latest] = await Promise.all([versionOf(exe), npmInstalled(NPM_PACKAGE.freebuff), npmLatest(NPM_PACKAGE.freebuff)]);
      entry.installed = program || launcher;
      entry.launcher = launcher;
      entry.latest = latest;
      entry.updatable = true;
      entry.note = launcher && program && launcher !== program ? `launcher ${launcher}` : null;
    } else if (NPM_PACKAGE[id] && (id === 'freebuff-mcp' || id === 'gemini')) {
      entry.installed = await npmInstalled(NPM_PACKAGE[id]);
      entry.latest = id === 'gemini' ? null : await npmLatest(NPM_PACKAGE[id]);
      entry.updatable = !SHOW_ONLY.has(id);
      if (SHOW_ONLY.has(id)) entry.note = 'deprecated for personal accounts; shown only';
    } else if (id === 'agy') {
      const [installed, latest, models, helpOk] = await Promise.all([
        versionOf(exe), agyLatest(exe), agyModels(exe), helpAllowsUpdate(id, exe),
      ]);
      entry.installed = installed;
      entry.latest = latest;
      entry.updatable = helpOk;
      entry.antigravityClaude = models.some((m) => /^claude-/i.test(m));
      entry.models = models;
      if (!entry.antigravityClaude) entry.note = 'no Claude models; antigravity-claude unavailable';
    } else {
      const [installed, latest, helpOk] = await Promise.all([
        versionOf(exe), npmLatest(NPM_PACKAGE[id] || id), helpAllowsUpdate(id, exe),
      ]);
      entry.installed = installed;
      entry.latest = latest;
      entry.updatable = helpOk;
      if (id === 'claude' && entry.source === 'winget') entry.note = 'WinGet install';
      // The opus and sonnet aliases resolve inside the CLI: an older one runs the previous models without saying so.
      if (id === 'claude' && installed && compareVersions(installed, CLAUDE_MODELS_NEED) < 0) entry.modelNote = `Claude Code ${CLAUDE_MODELS_NEED} or later is needed for Opus 5.6 and Sonnet 5.6; this PC has ${installed}, so Cortex runs the previous versions.`;
      if (id === 'copilot' && entry.source === 'winget') entry.note = 'WinGet install';
    }

    entry.updateAvailable = !!(entry.updatable && entry.installed && entry.latest && compareVersions(entry.installed, entry.latest) < 0);
    return entry;
  }

  const put = (e) => { state = state.map((s) => (s.id === e.id ? e : s)); detected.set(e.id, e); };
  async function refresh(ids = IDS) { await Promise.all(ids.map(async (id) => put(await probe(id)))); return state; }

  const busy = () => !!runner && runner.list().some((j) => j.state === 'queued' || j.state === 'running');

  function updatePlan(id) {
    const e = detected.get(id);
    if (!e || SHOW_ONLY.has(id) || !e.updatable) return null;
    if (id === 'freebuff' || id === 'freebuff-mcp') return { primary: ['npm', ['i', '-g', `${NPM_PACKAGE[id]}@latest`]] };
    if (id === 'agy') return { primary: [e.path, [NATIVE_UPDATE.agy]] };
    if (!e.path) return null;
    const winget = WINGET_ID[id];
    return {
      primary: [e.path, [NATIVE_UPDATE[id]]],
      fallback: winget && e.source === 'winget'
        ? ['winget', ['upgrade', '--id', winget, '-e', '--silent', '--accept-source-agreements', '--accept-package-agreements']]
        : null,
    };
  }

  async function runUpdate(id) {
    const plan = updatePlan(id);
    if (!plan) return { ok: false, output: 'not updatable' };
    try {
      const first = await run(plan.primary[0], plan.primary[1]);
      return { ok: true, output: tail(first) };
    } catch (err) {
      // A WinGet-owned install can refuse the vendor updater; let WinGet do it.
      if (plan.fallback) {
        try {
          const second = await run(plan.fallback[0], plan.fallback[1]);
          return { ok: true, output: tail(second) };
        } catch (again) {
          return { ok: false, output: tail((again && again.out) || (again && again.message) || 'failed') };
        }
      }
      return { ok: false, output: tail((err && err.out) || (err && err.message) || 'failed') };
    }
  }

  async function update(id) {
    if (typeof id !== 'string' || !IDS.includes(id)) return { ok: false, output: 'unknown cli' };
    if (updating) return { ok: false, output: 'another update is running' };
    if (busy()) return { ok: false, output: 'a job is queued or running' };
    if (!detected.has(id)) await refresh([id]);
    // Nothing to run: a show-only CLI, a missing install, or a CLI whose
    // --help never offered an updater. No refresh, so a refused update is free.
    if (!updatePlan(id)) return { ok: false, output: 'not updatable' };
    updating = id;
    let r;
    try { r = await runUpdate(id); } catch (e) { r = { ok: false, output: tail(e && e.message) }; }
    updating = null;
    await refresh([id]);
    return r;
  }

  function start() {
    timers = [setTimer(() => { void refresh(); timers.push(setEvery(() => void refresh(), EVERY)); }, START_DELAY)];
  }
  function stop() { timers.forEach((t) => { clear(t); clearEvery(t); }); timers = []; }

  return { status: () => state.map((s) => ({ ...s })), refresh, update, start, stop, isUpdating: () => updating };
}

module.exports = {
  createCliUpdates,
  compareVersions,
  semver,
  WORKER_CLI,
  IDS,
  NPM_PACKAGE,
  WINGET_ID,
  SHOW_ONLY,
};
