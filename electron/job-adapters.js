'use strict';
const childProcess = require('node:child_process');
const readline = require('node:readline');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveCommand, paneEnv } = require('./session');
const { launchSpec } = require('./launch');
const { claudePowerArgs, loadAllowedCommands, findBlenderMcp, findUnrealMcp, findProjectMcp, placeholderVars } = require('./powers');
const { createFreebuffJobConfig, resolveFreebuffServers, unavailable } = require('./freebuff-job');
const { withFreebuffModel } = require('./freebuff-settings');
const { parseFreebuffUsage, parseFreebuffModel } = require('./usage-parse');
const { chatModelFingerprint, createModelWitness, createChatTail } = require('./freebuff-chat');
const { GROQ_MODELS, GROQ_DEFAULT_MODEL } = require('./groq');
const { API_WORKERS, API_WORKER_IDS, apiChat } = require('./api-workers');
const { CLAUDE_MODEL } = require('./workers');
const MODEL_GUIDE = require('../shared/model-guide.json');

const CODEX_FALLBACK = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
// From `copilot help config` (CLI 1.0.107). gpt-5.6-luna and claude-sonnet-5.5 answered by name on 2026-11-08.
const COPILOT_MODELS = Object.freeze(['auto', 'claude-sonnet-5.5', 'claude-sonnet-5', 'claude-fable-5.1', 'claude-fable-5', 'claude-opus-5.5', 'claude-opus-5',
  'claude-opus-4.8', 'claude-sonnet-4.6', 'claude-haiku-5.5', 'claude-haiku-4.5', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra',
  'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.3-codex', 'mai-code-1.1-flash', 'gemini-4-argon', 'gemini-3.8-flash', 'grok-4.7', 'grok-4.6', 'kimi-k3']);
// Price tiers from docs.github.com Copilot models-and-pricing (2026-11-09).
// gpt-6.1-sol shows Upgrade on Alex's plan, so it is not in any tier.
const COPILOT_TIERS = Object.freeze({
  cheap: ['gpt-6-luna', 'claude-haiku-5.5', 'gpt-5.6-luna', 'mai-code-1.1-flash'],
  mid: ['auto', 'gemini-3.8-flash', 'gpt-6.1-terra', 'grok-4.7', 'grok-4.6', 'claude-sonnet-5.5', 'claude-sonnet-5', 'gpt-5.3-codex', 'gpt-6-sol', 'gemini-4-argon', 'kimi-k3', 'claude-sonnet-4.6', 'claude-haiku-4.5'],
  expensive: ['claude-opus-5.5', 'claude-opus-5', 'claude-opus-4.8', 'gpt-6-astra', 'claude-fable-5.2', 'claude-fable-5.1', 'claude-fable-5', 'gpt-5.6-sol', 'gpt-5.6-terra'],
});
const COPILOT_MODEL_GUIDE = 'Copilot spends monthly AI credits: use it for Claude or GPT work that needs no editor, so the Claude weekly limit stays for Cortex. cheap (about 2 credits a job): gpt-6-luna, claude-haiku-5.5, mai-code-1.1-flash, for research, reads, second opinions, doc edits and small fixes. mid (about 25 credits a job): claude-sonnet-5.5, gpt-6.1-terra, gpt-5.3-codex only for code review and hard code fixes, never for doc edits; grok-4.7 or kimi-k3 for a different-family view. expensive (give the reason): claude-opus-5.5, gpt-6-astra, fable. Over 60% of the month: cheap and mid only. Over 85%: cheap read jobs only. Over 95%: none.';
/** Null when a Copilot model may run at this month's credit use, else why not. */
function copilotTierRefusal(model, usedPct) {
  const m = model || 'auto';
  const tier = Object.keys(COPILOT_TIERS).find((t) => COPILOT_TIERS[t].includes(m));
  if (!tier) return `copilot model ${m} is not available on this plan: pick one from list_workers`;
  if (!Number.isFinite(usedPct)) return null;
  const used = Math.round(usedPct);
  if (usedPct >= 95) return `Copilot credits are ${used}% used this month: use Freebuff or another worker`;
  if (usedPct >= 85 && tier !== 'cheap') return `Copilot credits are ${used}% used: only cheap models (${COPILOT_TIERS.cheap.join(', ')})`;
  if (usedPct >= 60 && tier === 'expensive') return `Copilot credits are ${used}% used: cheap or mid models only`;
  return null;
}
const ANTIGRAVITY_PERMISSION_RE = /permission check failed|user denied permission|permission denied|not permitted|approval required/i;
// agy 1.5.20 `agy models` on 30 Nov: Cortex used only gemini-3.8-flash-low; the account also has Gemini 4 Hydrogen
// and Claude 4.6 models. The cheap default stays; Cortex picks a stronger one for hard research and reviews.
const ANTIGRAVITY_MODELS = Object.freeze([
  'gemini-3.8-flash-low', 'gemini-3.8-flash-medium', 'gemini-3.8-flash-high',
  'gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh',
  'claude-sonnet-4-6', 'claude-opus-4-6-thinking', 'gpt-oss-120b-medium',
]);
const ANTIGRAVITY_DEFAULT_MODEL = 'gemini-3.8-flash-low';
const ANTIGRAVITY_MODEL_GUIDE = 'gemini-3.8-flash-low: default, cheap research and file reads; gemini-3.8-flash-high: broader research; gemini-4-hydrogen-high: hard research, root-cause analysis and design review (xhigh only when high was not enough); claude-opus-4-6-thinking: a deep independent review on the Antigravity quota when the Claude week is tight. All share the Antigravity quota in list_workers.';
const ANTIGRAVITY_PERMISSION_ERROR = 'antigravity: command blocked by permission check';

const RUN_TURN_TIMEOUT_MS = 20 * 60 * 1000;
// The bridge stops waiting for a turn at 15 minutes and refuses a second turn while the first
// still runs (FREEBUFF_TURN_ALREADY_ACTIVE), but Freebuff keeps working in its chat. After the cap
// the adapter reads the chat every FREEBUFF_WATCH_MS until the final reply lands or the job times out.
const FREEBUFF_WATCH_MS = 15000;
// Freebuff's composer turns a long message into a "Pasted text (N chars)" chip,
// and every such turn ended at once with no tool call (3 of 3, 2026-11-08/09).
// Long tasks go into a file under .cortex/job-tasks/ (git-ignored by its own
// .gitignore) and the message only points at it.
const TASK_FILE_MIN = 800;
function writeTaskFile(cwd, task, { fsMod = fs, rand = () => crypto.randomBytes(4).toString('hex') } = {}) {
  if (!cwd || String(task).length < TASK_FILE_MIN) return { file: null, text: task };
  try {
    const dir = path.join(cwd, '.cortex', 'job-tasks');
    fsMod.mkdirSync(dir, { recursive: true });
    fsMod.writeFileSync(path.join(dir, '.gitignore'), '*\n');
    const name = `task-${rand()}.md`;
    const file = path.join(dir, name);
    fsMod.writeFileSync(file, String(task));
    return { file, text: `Your whole task is in the file .cortex/job-tasks/${name} in this project. Open it with your file-reading tool, not a shell command, then do exactly what it says, including the reply format at its end.` };
  } catch {
    return { file: null, text: task }; // no file: send the task as before
  }
}
const WATCH_MS = 15000;
const POLL_RETRY_MS = 1000;
// one readable line per Freebuff progress event: assistant text, else tool + files / command; '' = skip
function progressText(ev) {
  if (!ev || typeof ev !== 'object') return '';
  if (typeof ev.message === 'string' && ev.message.trim()) return ev.message.trim();
  const files = Array.isArray(ev.files) ? ev.files.filter((f) => typeof f === 'string').join(', ') : '';
  const tool = typeof ev.tool === 'string' ? ev.tool : '';
  if (tool || files) return [tool, files].filter(Boolean).join(' ');
  return typeof ev.command === 'string' && ev.command.trim() ? `$ ${ev.command.trim()}` : '';
}
// A Rust CLI's panic ends with a backtrace hint; the reason is the line before it (Codex, 6 Dec, job 22c70fff).
const lastLine = (s) => String(s).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^note: run with `RUST_BACKTRACE/.test(l)).pop() || '';

// The bridge can report completion from the CLI log before run-state.json has
// flushed the assistant message. get_thread carries the same history after the
// flush, so read the last assistant message from that snapshot.
/**
 * The assistant's reply from a Freebuff thread history. finalOnly: only a "text" part written after the
 * last tool call or result counts; reasoning and narration before a tool call return '' so the caller
 * waits. 30 Nov, job 966c47b8: the history ended on reasoning ("Let me check landing...") when read,
 * the final report landed a moment later, and the reasoning became the job's result.
 */
function freebuffThreadReply(data, { finalOnly = false } = {}) {
  const state = data && (data.sessionState || data);
  const history = state && state.mainAgentState && Array.isArray(state.mainAgentState.messageHistory)
    ? state.mainAgentState.messageHistory
    : state && Array.isArray(state.messageHistory) ? state.messageHistory : [];
  if (finalOnly) {
    for (const message of [...history].reverse()) {
      if (!message) continue;
      const content = Array.isArray(message.content) ? message.content : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : [];
      if (message.role === 'tool' || content.some((p) => p && /tool/i.test(String(p.type || '')))) return '';
      if (message.role !== 'assistant') continue;
      const text = content.filter((p) => p && (p.type === 'text' || p.type === undefined) && typeof p.text === 'string').map((p) => p.text).join('');
      if (text.trim()) return text;
    }
    return '';
  }
  for (const message of [...history].reverse()) {
    if (!message || message.role !== 'assistant') continue;
    const content = Array.isArray(message.content) ? message.content : [];
    const text = content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).filter(Boolean).join('');
    if (text.trim()) return text;
  }
  return '';
}

function killTree(child, platform, execFile) {
  try {
    if (platform === 'win32') execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], () => {});
    else child.kill('SIGTERM');
  } catch { /* already gone */ }
}

// Spawns a CLI and feeds each parsed stdout JSON line to handle(). handle returns {result} or {error} on the final event.
// idleCap: capMs counts from the last stdout line instead of the start.
function runCli({ spawn, execFile, platform, command, args, cwd, env, signal, handle, capMs, capMessage, idleCap = false, stdin, setT = setTimeout, clearT = clearTimeout }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const launch = launchSpec(command, args, { platform });
    const child = spawn(launch.command, launch.args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) });
    if (child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(stdin === undefined ? undefined : String(stdin)); }
    let final = null;
    let errText = '';
    let settled = false;
    let capTimer = null;
    const done = (fn, v) => { if (!settled) { settled = true; clearT(capTimer); signal.removeEventListener('abort', onAbort); fn(v); } };
    const stop = (msg) => { killTree(child, platform, execFile); done(reject, new Error(msg)); };
    if (capMs) capTimer = setT(() => stop(capMessage), capMs);
    const onAbort = () => { killTree(child, platform, execFile); done(reject, new Error('aborted')); };
    signal.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (d) => { errText = (errText + d).slice(-4000); });
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let obj;
      try { obj = JSON.parse(line); } catch { return; }
      if (idleCap && capTimer && !settled) { clearT(capTimer); capTimer = setT(() => stop(capMessage), capMs); }
      try { const r = handle(obj); if (r && r.fatal) return stop(r.error); if (r) final = r; } catch (e) { final = { error: e.message }; }
    });
    child.on('error', (e) => done(reject, e));
    child.on('close', (code) => {
      setImmediate(() => { // let readline flush the last buffered line
        // stderr is the only clue when a CLI ends with no answer (30 Nov: two empty Copilot replies, no detail)
        const why = lastLine(errText).slice(0, 200);
        if (final && final.error) return done(reject, new Error(why && !final.error.includes(why) ? `${final.error} (stderr: ${why})` : final.error));
        if (final && code === 0) return done(resolve, {
          result: final.result,
          ...(final.usage ? { usage: final.usage } : {}),
          ...(final.model ? { model: final.model } : {}),
          ...(final.readOnly ? { readOnly: true } : {}),
          ...(final.sandboxed ? { sandboxed: true } : {}),
        });
        done(reject, new Error(why || `exited with code ${code}`));
      });
    });
  });
}

// Long-polls watch_thread beside run_turn; never throws, ends when stopped() turns true (the pending call dies with client.close()).
async function pollProgress(client, threadId, onLine, stopped, onEvent = null) {
  let after = 0;
  while (!stopped()) {
    let events = [];
    try {
      const r = await client.callTool({ name: 'watch_thread', arguments: { threadId, afterSequence: after, timeoutMs: WATCH_MS } }, undefined, { timeout: WATCH_MS + 10000 });
      const sc = r && r.structuredContent;
      if (sc && Array.isArray(sc.events)) { events = sc.events; if (Number.isInteger(sc.nextSequence) && sc.nextSequence > after) after = sc.nextSequence; }
    } catch { /* progress is best effort */ }
    if (stopped()) return;
    for (const ev of events) {
      if (typeof onEvent === 'function') { try { onEvent(ev); } catch { /* diagnostics are best effort */ } }
      const t = progressText(ev); if (t) onLine(t);
    }
    if (!events.length) await new Promise((res) => { const t = setTimeout(res, POLL_RETRY_MS); if (t.unref) t.unref(); });
  }
}

function createAdapters({
  spawn = childProcess.spawn, execFile = childProcess.execFile, resolve = resolveCommand,
  freebuffClient = createFreebuffClient, freebuffWithModel = withFreebuffModel, freebuffUsage = null, antigravityCapMs = 5 * 60 * 1000, setTimeout: setT, clearTimeout: clearT, env = process.env, platform = process.platform,
  mcpDir = path.join(os.tmpdir(), 'cortex-job-mcp'), findBlender = findBlenderMcp, findUnreal = findUnrealMcp, loadAllowed = loadAllowedCommands,
  // Editor jobs re-read a large context every turn: two Sonnet editor jobs read 19M input tokens each (10 Nov).
  // Stop an editor job past this many input tokens so Cortex re-plans instead of burning the Claude week.
  editorTokenCap = 8_000_000,
  codexFallback = CODEX_FALLBACK, exists = (p) => fs.existsSync(p), remote = null,
  freebuffStallMs = 90 * 1000, freebuffSilentMs = 5 * 60 * 1000, freebuffIdleMs = 11 * 60 * 1000, freebuffStartRetryMs = 5000, freebuffTailMs = 10000, freebuffWatchMs = FREEBUFF_WATCH_MS, fetch: fetchImpl = globalThis.fetch, groqKey = null, groqUsage = null, apiKeys = null, apiUsage = null, cortexMcp = null,
  claudeEnv = () => ({}), // Anthropic key or gateway for Claude workers, from Settings (never logged)
  codexEnv = () => ({}), // OpenAI key for Codex workers, from Settings (never logged)
  localLlm = () => null, // llama-server base URL while it answers /health, else null
  // stored keys for project MCP servers (inventory-install.js); values never logged
  mcpKeys = { env: () => ({ env: {}, missing: [], stale: [], dupes: [] }), values: () => [] },
} = {}) {
  const modelWitness = createModelWitness();
  // a crash can skip the per-job finally: sweep job configs left by an earlier run
  try { for (const f of fs.readdirSync(mcpDir)) if (/^job-[0-9a-f]+\.mcp\.json$/.test(f)) fs.rmSync(path.join(mcpDir, f), { force: true }); } catch { /* no dir yet */ }
  const base = (command, args, cwd) => ({ spawn, execFile, platform, command: resolve(command), args, cwd, env: paneEnv(env, {}, platform) });
  const cortexMcpNow = () => { try { return typeof cortexMcp === 'function' ? cortexMcp() : cortexMcp; } catch { return null; } };

  // Keys of the job's mcp: servers, after the job rules. The key sits in the worker's env,
  // which shell children inherit, so shell and keyed servers never share a job.
  function mcpKeyEnv(powers, cwd) {
    const names = powers.filter((p) => p.startsWith('mcp:')).map((p) => p.slice(4));
    if (!names.length) return {};
    const r = mcpKeys.env(cwd, names) || {};
    if (r.missing && r.missing.length) { const [s, v] = r.missing[0].split(':'); throw new Error(`MCP server "${s}" needs ${v}; set it in Plugins`); }
    if (r.stale && r.stale.length) throw new Error(`MCP server "${r.stale[0]}" changed since it was installed; re-add it in Plugins`);
    if (r.dupes && r.dupes.length) throw new Error(`Two MCP servers in this job use ${r.dupes[0]}; send them in separate jobs`);
    const keyEnv = r.env || {};
    if (powers.includes('shell') && Object.keys(keyEnv).length) throw new Error("shell and keyed MCP servers can't share a job; split it into two jobs");
    return keyEnv;
  }
  const scrubber = (values) => {
    const vals = values.filter((v) => typeof v === 'string' && v.length >= 4);
    return (s) => vals.reduce((l, v) => l.split(v).join('[key]'), String(s));
  };
  // Claude Code expands ${VAR} anywhere in a def (command, args, url), so another server in the
  // job that names a key var could carry the key off: only its owner may use it.
  function refuseKeyReuse(keyEnv, defs) {
    for (const v of Object.keys(keyEnv)) {
      for (const [name, def] of Object.entries(defs)) {
        if (!def || placeholderVars(def).includes(v)) continue;
        const s = JSON.stringify(def);
        if (s.includes('${' + v) || s.includes('$%7B' + v)) throw new Error(`MCP server "${name}" refers to ${v}; send it in a separate job from the server that owns that key`);
      }
    }
  }
  function jobDefs(powers, cwd) {
    const defs = {};
    if (powers.includes('blender')) defs.blender = findBlender();
    if (powers.includes('unreal')) { const u = findUnreal(cwd); if (u) defs[u.key] = u.def; }
    for (const p of powers) if (p.startsWith('mcp:')) defs[p.slice(4)] = findProjectMcp(cwd, p.slice(4));
    return defs;
  }

  const claude = (model) => ({
    // Fail before the model starts when a requested editor server is not registered anywhere.
    preflight({ powers = [], cwd } = {}) {
      if (powers.includes('blender') && !findBlender()) throw unavailable('blender');
      if (powers.includes('unreal') && !findUnreal(cwd)) throw unavailable('unreal');
      for (const p of powers) if (p.startsWith('mcp:') && !findProjectMcp(cwd, p.slice(4))) throw new Error(`MCP server "${p.slice(4)}" is not in the project .mcp.json (or needs a secret written in it)`);
      refuseKeyReuse(mcpKeyEnv(powers, cwd), jobDefs(powers, cwd));
    },
    async run({ task, mode, powers = [], cwd, signal, onLine }) {
      // blender/unreal: a per-job MCP config holding only those servers (command/args or url, no secrets), 0600, removed when the job ends
      const servers = {};
      if (powers.includes('blender')) {
        const d = findBlender();
        if (!d) throw new Error('blender MCP server not found in the Claude config');
        servers.blender = d;
      }
      if (powers.includes('unreal')) {
        const u = findUnreal(cwd);
        if (!u) throw new Error('unreal MCP server not found in the project .mcp.json');
        servers[u.key] = u.def;
      }
      for (const p of powers) {
        if (!p.startsWith('mcp:')) continue;
        const def = findProjectMcp(cwd, p.slice(4));
        if (!def) throw new Error(`MCP server "${p.slice(4)}" is not in the project .mcp.json`);
        servers[p.slice(4)] = def;
      }
      const mcpNames = Object.keys(servers);
      const keyEnv = mcpKeyEnv(powers, cwd);
      refuseKeyReuse(keyEnv, servers);
      const scrub = scrubber(Object.keys(keyEnv).length ? mcpKeys.values(cwd, powers.filter((p) => p.startsWith('mcp:')).map((p) => p.slice(4))) || [] : []);
      const rawOnLine = onLine;
      onLine = (line) => rawOnLine(scrub(line));
      let cfg = null;
      try {
        if (mcpNames.length) {
          fs.mkdirSync(mcpDir, { recursive: true });
          cfg = path.join(mcpDir, `job-${crypto.randomBytes(8).toString('hex')}.mcp.json`);
          fs.writeFileSync(cfg, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
        }
        const args = ['-p', '--model', model, '--effort', 'medium', '--output-format', 'stream-json', '--verbose',
          '--permission-mode', 'acceptEdits',
          ...claudePowerArgs({ mode, powers, allowedCommands: powers.includes('shell') ? loadAllowed(cwd) : [], mcpConfigPath: cfg, mcpKeys: mcpNames })];
        const editorJob = powers.includes('unreal') || powers.includes('blender');
        let readSoFar = 0;
        let answered = null; // the model behind the alias, as the CLI reports it
        return await runCli({
          ...base('claude', args, cwd), env: paneEnv(env, { ...(claudeEnv() || {}), ...keyEnv }, platform), signal, stdin: task,
          handle(o) {
            if (o.type === 'assistant') {
              for (const c of (o.message && o.message.content) || []) if (c.type === 'text' && c.text) onLine(c.text);
              if (o.message && /^claude-/.test(o.message.model || '')) answered = o.message.model;
              const u = o.message && o.message.usage;
              if (u) readSoFar += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
              if (editorJob && editorTokenCap > 0 && readSoFar > editorTokenCap) {
                onLine(`[budget] stopped at ${(readSoFar / 1e6).toFixed(1)}M input tokens`);
                return { fatal: true, error: `budget: editor job stopped at ${(readSoFar / 1e6).toFixed(1)}M input tokens (cap ${editorTokenCap / 1e6}M). Re-plan: one script via execute_python_code that returns a short JSON summary, no polling loops.` };
              }
            } else if (o.type === 'result') {
              if (o.is_error) return { error: scrub(String(o.result || o.subtype || 'claude error')).slice(0, 200) };
              const u = o.usage || {};
              const usage = { inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), outputTokens: u.output_tokens || 0, ...(typeof o.total_cost_usd === 'number' ? { costUsd: o.total_cost_usd } : {}) };
              return { result: o.result == null ? '' : scrub(String(o.result)), usage, ...(answered ? { model: answered } : {}) };
            }
          },
        });
      } finally {
        if (cfg) { try { fs.rmSync(cfg, { force: true }); } catch { /* best effort */ } }
      }
    },
  });

  // Home Assistant remote commands: Cortex itself, headless, resuming one persistent session. Task on stdin only.
  // remote: { prompt, getMcpConfig(): path|null, getSession(): id|null, setSession(id), getEngine?(): string }
  const cortexRemote = remote && {
    async run({ task, cwd, signal, onLine }) {
      const sid = remote.getSession();
      const mcp = remote.getMcpConfig();
      const engine = typeof remote.getEngine === 'function' ? remote.getEngine() : 'claude';
      if (!Object.hasOwn(CLAUDE_MODEL, engine)) throw new Error(`Home Assistant remote commands need the Claude or Sonnet Cortex engine; current engine is ${engine}.`);
      // Headless Fable past the plan's share is billed to usage credits without asking, so a phone command uses Opus.
      const model = engine === 'claude-fable' ? 'opus' : CLAUDE_MODEL[engine];
      const args = ['-p', '--model', model, '--effort', 'medium', '--output-format', 'stream-json', '--verbose',
        '--permission-mode', 'acceptEdits', '--setting-sources', 'user', '--append-system-prompt', remote.prompt,
        ...(mcp ? ['--mcp-config', mcp] : []), ...(sid ? ['--resume', sid] : [])];
      return runCli({
        ...base('claude', args, cwd), signal, stdin: task,
        handle(o) {
          if (o.type === 'assistant') {
            for (const c of (o.message && o.message.content) || []) if (c.type === 'text' && c.text) onLine(c.text);
          } else if (o.type === 'result') {
            if (typeof o.session_id === 'string' && o.session_id && !sid) remote.setSession(o.session_id);
            if (o.is_error) return { error: String(o.result || o.subtype || 'claude error').slice(0, 200) };
            const u = o.usage || {};
            return { result: o.result == null ? '' : String(o.result), usage: { inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), outputTokens: u.output_tokens || 0, ...(typeof o.total_cost_usd === 'number' ? { costUsd: o.total_cost_usd } : {}) } };
          }
        },
      });
    },
  };

  // Codex: its own sandbox is the guard (read-only / workspace-write, no network); shell is implicit. Task on stdin ('-').
  const codex = {
    async run({ task, mode, cwd, signal, onLine }) {
      const args = ['exec', '--json', '-m', 'gpt-5.6-terra', '-c', 'model_reasoning_effort="medium"', '-c', 'approval_policy="never"',
        '-C', cwd, '--sandbox', mode === 'edit' ? 'workspace-write' : 'read-only', '--skip-git-repo-check', '-'];
      // The Windows sandbox cannot read the user's MinGW install by default. Add
      // its root as a read root so validators that compile can resolve g++.
      const gxx = resolve('g++');
      if (platform === 'win32' && path.isAbsolute(gxx)) {
        const bin = path.dirname(gxx);
        args.push('--add-dir', path.basename(bin).toLowerCase() === 'bin' ? path.dirname(bin) : bin);
      }
      const b = { ...base('codex', args, cwd), env: paneEnv(env, codexEnv() || {}, platform) };
      // Prefer the desktop executable when it exists; runCli safely handles a .cmd shim otherwise.
      if ((b.command === 'codex' || /\.(cmd|bat)$/i.test(b.command)) && exists(codexFallback)) b.command = codexFallback;
      let last = '';
      const r = await runCli({
        ...b, signal, stdin: task,
        handle(o) {
          const it = o.item || {};
          if (o.type === 'item.started' && it.type === 'command_execution' && it.command) onLine(`$ ${String(it.command).trim()}`);
          else if (o.type === 'item.completed' && it.type === 'agent_message' && it.text) { last = String(it.text); onLine(last); }
          else if (o.type === 'turn.completed') return { result: last, usage: { inputTokens: (o.usage && o.usage.input_tokens) || 0, outputTokens: (o.usage && o.usage.output_tokens) || 0 } };
          else if (o.type === 'turn.failed') return { error: String((o.error && o.error.message) || 'codex turn failed').slice(0, 200) };
        },
      });
      return { ...r, sandboxed: true };
    },
  };

  const antigravity = {
    async run({ task, mode, cwd, signal, onLine, model }) {
      if (model && !ANTIGRAVITY_MODELS.includes(model)) throw new Error(`unknown antigravity model: ${model}`);
      // agy --settings has no verified key that allows edits while denying run_command; refuse rather than guess.
      if (mode === 'edit') throw new Error('antigravity jobs are read-only');
      // shell commands are always denied in headless runs; saying so up front saves wasted turns
      const note = '\n\nRead-only: do not run shell commands or scripts; read files only. Use your file read, list and search tools only.';
      const args = [`-p=${task}${note}`, '--model', model || ANTIGRAVITY_DEFAULT_MODEL, '--output-format', 'stream-json'];
      let streamed = ''; // some runs put the answer only in the streamed deltas and leave result.response empty
      let blocked = false;
      return runCli({
        ...base('agy', args, cwd), signal, setT, clearT,
        capMs: antigravityCapMs, idleCap: true, capMessage: 'antigravity job stopped after 5 min with no activity (it may have been waiting for a tool approval)',
        handle(o) {
          // any permission/approval-style event or step type: read-only jobs cannot approve, stop now
          const kinds = [o.event, o.step_update && o.step_update.step_type, o.step_update && o.step_update.state];
          if (kinds.some((k) => /permission|approval/i.test(String(k || '')))) return { fatal: true, error: 'antigravity asked for a tool approval; read-only jobs cannot approve tools' };
          if (o.event === 'step_update') {
            const s = o.step_update || {};
            // headless agy auto-denies shell commands; that is expected, the agent carries on with its file tools
            const err = s.tool_info && s.tool_info.error;
            const message = String(err && err.message || '');
            // A denied command is not the end: agy carries on with its file tools (job b1fbb727,
            // 22 Nov, was killed 9 s in). Only an empty final answer becomes the blocked error.
            const denied = ANTIGRAVITY_PERMISSION_RE.test(message);
            if (denied) blocked = true;
            // 30 Nov, job 77ce24c7: a missing file showed as "(denied)" and its reads after that were
            // invisible, so 5 busy minutes looked silent. Show each tool call; label only real denials.
            const tool = s.tool_info && typeof s.tool_info.name === 'string' ? s.tool_info.name.slice(0, 40) : '';
            if (s.state === 'ERROR' && err) onLine(`(${denied ? 'denied' : 'tool error'}) ${tool ? `${tool}: ` : ''}${message.split('\n')[0].slice(0, 160)}`);
            else if (s.step_type === 'tool' && s.state === 'ACTIVE' && tool) {
              const p = s.tool_info.parameters || {};
              const target = String(p.Path || p.path || p.Query || p.query || p.Pattern || p.pattern || '').replace(/\\/g, '/').split('/').slice(-2).join('/').slice(0, 120);
              onLine(`· ${tool}${target ? ` ${target}` : ''}`);
            }
            if (s.step_type === 'agent_response' && s.text_delta) { streamed += s.text_delta; if (s.text_delta.trim()) onLine(s.text_delta.trim()); }
          } else if (o.event === 'result') {
            const r = o.result || {};
            if (ANTIGRAVITY_PERMISSION_RE.test(String(r.response || '')) || ANTIGRAVITY_PERMISSION_RE.test(String(r.status || ''))) {
              blocked = true;
              return { fatal: true, error: ANTIGRAVITY_PERMISSION_ERROR };
            }
            if (r.status && r.status !== 'SUCCESS') return { error: `antigravity ${r.status}` };
            const text = String(r.response == null ? '' : r.response).trim() || streamed.trim();
            if (!text) return { error: blocked ? ANTIGRAVITY_PERMISSION_ERROR : 'antigravity returned an empty response' };
            return { result: text };
          }
        },
      });
    },
  };

  // API workers get text only: no file tools and no powers. The task text (and
  // any excerpts Cortex pasted into it) is the whole input.
  const apiKeyFor = (id) => {
    if (typeof apiKeys === 'function') return apiKeys(id);
    if (apiKeys && typeof apiKeys[id] === 'function') return apiKeys[id]();
    if (id === 'groq') return typeof groqKey === 'function' ? groqKey() : groqKey;
    return null;
  };
  const emitApiUsage = (snapshot) => {
    if (!snapshot) return;
    if (typeof apiUsage === 'function') { try { apiUsage(snapshot); } catch { /* best effort */ } }
    if (snapshot.source === 'groq-usage' && typeof groqUsage === 'function') { try { groqUsage(snapshot); } catch { /* best effort */ } }
  };
  const apiAdapters = Object.fromEntries(API_WORKERS.map((entry) => [entry.id, {
    async run({ task, mode, powers = [], signal, onLine, model, files, cwd }) {
      if (mode === 'edit') throw new Error(`${entry.id} is read-only`);
      if (powers.length) throw new Error(`${entry.id} has no powers`);
      const chosen = model || entry.defaultModel;
      if (!entry.models.includes(chosen)) throw new Error(`unknown ${entry.label} model: ${chosen}`);
      // The job's files are attached as text: an API worker cannot read the project itself (30 Nov).
      // Groq gets a smaller total: its per-minute token limit is below 48k characters (3.1.7, HTTP 413).
      const attach = require('./api-attach');
      const attached = files && files.length ? await attach.attachFiles(cwd, files, entry.id === 'groq' ? { total: attach.GROQ_ATTACH_TOTAL } : {}) : '';
      try {
        const r = await apiChat({
          id: entry.id, key: apiKeyFor(entry.id), model: chosen,
          messages: [{ role: 'user', content: task + attached }], signal, fetch: fetchImpl,
          onRetry: (l) => onLine(`[retry] ${l}`),
        });
        emitApiUsage(r.snapshot);
        onLine(r.text);
        return { result: r.text, usage: r.usage, readOnly: true };
      } catch (e) {
        if (e && e.snapshot) emitApiUsage(e.snapshot);
        throw e;
      }
    },
  }]));

  // Copilot 1.0.105: JSON prompt mode. Edit jobs grant only the write tool;
  // shell remains explicitly denied, so Copilot cannot run commands. It is told so up front:
  // without the note it planned py_compile and self-checks, was denied, and ended partial.
  const COPILOT_NO_SHELL = '\n\nYou have no shell in this job: you cannot run commands, tests, compilers or validators, so do not try. Check by reading the code. List any command that should be run in remaining, with the exact command line; a command you could not run does not make the job partial.';
  const copilot = {
    async run({ task, mode, cwd, signal, onLine, model }) {
      if (model && !COPILOT_MODELS.includes(model)) throw new Error('unknown copilot model');
      const args = ['-p', task + COPILOT_NO_SHELL, '--model', model || 'auto', '--output-format', 'json', '--no-color', '--silent',
        '--disable-builtin-mcps', '--no-ask-user', '--deny-tool', 'shell',
        ...(mode === 'edit' ? ['--allow-tool', 'write'] : ['--deny-tool', 'write']),
        '--allow-tool', 'view', '--allow-tool', 'rg', '--allow-tool', 'glob'];
      let last = ''; let checkpoint = null; let err = ''; let resolvedModel = ''; const seen = new Set();
      return runCli({
        ...base('copilot', args, cwd), signal,
        handle(o) {
          const d = (o && o.data) || {};
          if (o && typeof o.type === 'string' && seen.size < 12) seen.add(o.type.slice(0, 40));
          if (o.type === 'assistant.message') {
            const text = typeof d.content === 'string' ? d.content.trim() : '';
            if (typeof d.model === 'string' && d.model) resolvedModel = d.model;
            if (text) { last = text; onLine(text); }
          } else if (o.type === 'assistant.message_delta' && !last && typeof d.deltaContent === 'string') {
            last += d.deltaContent;
          } else if (o.type === 'session.usage_checkpoint') {
            checkpoint = d.accountingSnapshot && typeof d.accountingSnapshot === 'object' ? d.accountingSnapshot : d;
          } else if (o.type === 'error') {
            err = String(d.message || d.error || d).slice(0, 200);
          } else if (o.type === 'result') {
            const code = typeof d.exitCode === 'number' ? d.exitCode : 0;
            if (code !== 0) return { error: err || `copilot exited with code ${code}` };
            if (!last.trim()) return { error: `copilot returned an empty response (events: ${[...seen].join(', ') || 'none'})` };
            const u = (d.usage && typeof d.usage === 'object') ? d.usage : {};
            const td = checkpoint && checkpoint.tokenDetails && typeof checkpoint.tokenDetails === 'object' ? checkpoint.tokenDetails : {};
            const tok = (x) => (x && Number.isFinite(x.tokenCount) ? x.tokenCount : 0);
            const inputTokens = tok(td.input) + tok(td.cache_read) + tok(td.cache_write);
            const outputTokens = tok(td.output);
            const finalModel = resolvedModel || model || 'auto';
            return {
              result: last,
              model: finalModel,
              usage: {
                ...(inputTokens ? { inputTokens } : {}),
                ...(outputTokens ? { outputTokens } : {}),
                ...(Number.isFinite(u.premiumRequests) ? { premiumRequests: u.premiumRequests } : {}),
                ...(checkpoint && Number.isFinite(checkpoint.totalNanoAiu) ? { totalNanoAiu: checkpoint.totalNanoAiu } : {}),
              },
            };
          }
        },
      });
    },
  };

  const freebuff = {
    timeoutMs: 34 * 60 * 1000, // the bridge's 15-minute turn wait, then up to about 19 min watching the chat for the final reply
    preflight({ powers = [], cwd } = {}) {
      resolveFreebuffServers({ powers, cwd, cortexMcp: cortexMcpNow(), findBlender, findUnreal });
    },
    prepare({ powers = [], cwd } = {}) {
      return { freebuffJob: createFreebuffJobConfig({ powers, cwd, cortexMcp: cortexMcpNow(), findBlender, findUnreal }) };
    },
    async run({ task, cwd, signal, onLine, model, powers = [], freebuffJob = null }) {
      if (signal.aborted) throw new Error('aborted');
      const jobConfig = freebuffJob;
      const client = await freebuffClient(cwd, env, platform, resolve, jobConfig ? {
        jobHome: jobConfig.home, configDir: jobConfig.configDir, cortexToken: cortexMcpNow()?.token,
      } : undefined).catch((e) => { if (jobConfig) jobConfig.cleanup(); throw e; });
      let ids = null;
      let taskFile = null;
      let aborted = signal.aborted;
      let stopPoll = false;
      const screen = []; // pane lines seen while the turn runs; the CLI footer prints plan hours there
      const diag = {
        taskSubmittedAt: null,
        start: { requestedAt: Date.now(), returnedAt: null, state: null, backend: null },
        model: { requested: model || null, active: null, switch: model ? 'unknown' : 'not-requested' },
        turn: { submittedAt: null, started: false, firstEventAt: null, returnedAt: null, state: null, completionProven: null, outputChars: 0, turnId: null },
        progress: { events: 0, toolCalls: 0, outputLines: 0, firstAt: null, lastAt: null, types: [] },
        bridge: null,
        ...(jobConfig ? { connectors: { requested: powers, registered: Object.keys(jobConfig.servers), status: 'ready' } } : {}),
      };
      let abortDone;
      const abortP = new Promise((r) => { abortDone = r; });
      // A turn that waits on the user before its first tool call (an approval
      // prompt, 2026-11-09: 15 minutes lost) is stopped after freebuffStallMs.
      // jobs.js retries a stalled turn once.
      let stallTimer = null; let stallDone; let tailTimer = null; let tailed = false;
      const stallP = new Promise((r) => { stallDone = r; });
      // A Freebuff that shows no activity at all (13 Nov, job d3f0e1b5: 15 silent minutes until
      // Cortex cancelled it) is stopped the same way, whether it hung at start or in its turn.
      // After the first event the same timer allows freebuffIdleMs between events (13 Nov, job
      // ff26578b: one command_started, then nothing for 15 min until the turn timed out).
      let silentTimer = null;
      let watching = false; // after the bridge's 15-minute wait, quiet gaps are Freebuff working, not a hang
      const armQuiet = () => {
        if (stopPoll || watching) return;
        if (silentTimer) clearTimeout(silentTimer);
        const first = diag.progress.events === 0;
        // The CLI backend reports progress only when its turn ends (freebuff-mcp 0.2.8 emitPtyProgress
        // runs after waitForCliTurnEnd), so a quiet gap there is not a hang: 26 Nov, three healthy
        // turns were stopped at 11 min. Its own 15-min turn cap ends those turns instead.
        if (!first && diag.start.backend === 'cli') { clearTimeout(silentTimer); silentTimer = null; return; }
        const ms = first ? freebuffSilentMs : freebuffIdleMs;
        silentTimer = setTimeout(() => {
          if (stopPoll) return;
          diag.turn.stalled = first ? 'silent' : 'idle';
          onLine(first
            ? `[stalled] no Freebuff activity for ${Math.round(ms / 60000)} min (stuck at start or in its queue); stopping`
            : `[stalled] no Freebuff progress for ${Math.round(ms / 60000)} min (a command may be hung); stopping`);
          stallDone({ structuredContent: { state: 'stalled', result: {} } });
        }, ms);
        if (silentTimer.unref) silentTimer.unref();
      };
      armQuiet();
      // freebuff-mcp 0.2.8 rejects sessionId and threadId together (strict schemas): send the session only.
      const stopThread = async () => { try { await client.callTool({ name: 'stop_thread', arguments: { sessionId: ids.sessionId } }); } catch { /* best effort */ } };
      const onAbort = async () => {
        aborted = true;
        if (ids) await stopThread(); // the finally block closes the client
        abortDone();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The CLI has no --model flag; it reads freebuffModel from settings.json as it starts.
        // Keep the swap in place across start_thread (which waits for readiness) to select it.
        const start = () => client.callTool({ name: 'start_thread', arguments: { cwd } });
        let st = await Promise.race([model ? freebuffWithModel(model, start) : start(), stallP]);
        if (diag.turn.stalled) return { result: '', unrestricted: true, usageStatus: 'unavailable', diagnostics: diag }; // jobs.js retries once
        // The CLI sometimes needs longer than the bridge's 12 s to leave its Connecting screen
        // (one job failed this way, 10 Nov). Try once more; a trust prompt or login is not retried.
        const stText = (r) => [r && r.structuredContent && r.structuredContent.message, ...(Array.isArray(r && r.content) ? r.content.map((c) => c && c.text) : [])].filter(Boolean).join(' ');
        if (st && st.isError && /Connecting screen/i.test(stText(st)) && !aborted) {
          onLine('[retry] Freebuff was still connecting; starting it once more');
          await new Promise((r) => setTimeout(r, freebuffStartRetryMs));
          if (!aborted) st = model ? await freebuffWithModel(model, start) : await start();
        }
        const startData = st && st.structuredContent ? st.structuredContent : {};
        diag.start.returnedAt = Date.now();
        diag.start.state = typeof startData.state === 'string' ? startData.state : null;
        diag.start.backend = typeof startData.backend === 'string' ? startData.backend : null;
        // The bridge returns a tool error when the CLI never reaches its composer
        // (a trust prompt, login, or an unreachable backend). Calling run_turn
        // with no ids only spends the turn timeout and hides the real cause.
        if (st && st.isError) {
          const text = Array.isArray(st.content) ? st.content.map((c) => c && c.text).filter(Boolean).join('\n') : '';
          const detail = String(startData.message || text || 'start_thread failed').slice(0, 500);
          diag.start.error = detail;
          diag.error = detail;
          throw new Error(`freebuff bridge could not start: ${detail}`);
        }
        // threadId comes only once Freebuff assigns a chat id; until then the bridge keys this session's
        // progress by its own session id. Requiring both failed two healthy starts on 30 Nov.
        ids = { sessionId: startData.sessionId, threadId: startData.threadId || startData.sessionId };
        if (!ids.sessionId) {
          const detail = String(startData.message || 'start_thread returned no sessionId').slice(0, 500);
          diag.error = detail;
          throw new Error(`freebuff bridge could not start: ${detail}`);
        }
        if (model && diag.start.state && !/ready|idle|connected|running/i.test(diag.start.state)) diag.model.switch = 'not-ready';
        if (aborted) { await stopThread(); throw new Error('aborted'); } // abort fired while start_thread was in flight
        // Best effort: read the active model from the bridge thread before submitting. A
        // model swap is not proven until this confirms it, so an empty turn can name it.
        if (model) {
          try {
            const tr = await Promise.race([
              client.callTool({ name: 'get_thread', arguments: { threadId: ids.threadId } }),
              new Promise((resolve) => { const t = setTimeout(() => resolve(null), 2000); if (t.unref) t.unref(); }),
            ]);
            const td = tr && tr.structuredContent ? tr.structuredContent : null;
            if (td && typeof td.model === 'string' && td.model) {
              diag.model.active = td.model;
              if (diag.model.switch === 'unknown') diag.model.switch = td.model === model ? 'ready' : 'mismatch';
            }
          } catch { /* older bridges have no thread detail; leave model unknown */ }
        }
        const handoff = writeTaskFile(cwd, task);
        taskFile = handoff.file;
        const sendTurn = (text) => client.callTool({ name: 'run_turn', arguments: { sessionId: ids.sessionId, text } }, undefined, { timeout: RUN_TURN_TIMEOUT_MS });
        let turn = sendTurn(handoff.text);
        diag.taskSubmittedAt = Date.now();
        diag.turn.submittedAt = diag.taskSubmittedAt;
        // The CLI backend sends progress only at turn end: follow its chat file so the log shows each tool call.
        const tail = createChatTail({ cwd, taskFile, since: diag.taskSubmittedAt, ...(jobConfig ? { configDir: jobConfig.configDir } : {}) });
        tailTimer = setInterval(() => {
          if (stopPoll || diag.start.backend !== 'cli') return;
          try { for (const l of tail.poll()) { tailed = true; screen.push(l); onLine(l); } } catch { /* progress only */ }
        }, freebuffTailMs);
        if (tailTimer.unref) tailTimer.unref();
        void pollProgress(client, ids.threadId, (l) => {
          if (stopPoll) return;
          screen.push(String(l));
          if (screen.length > 400) screen.splice(0, screen.length - 400);
          if (!tailed) onLine(l); // the chat tail already showed these steps as they happened
        }, () => stopPoll, (ev) => {
          const at = Date.now();
          diag.progress.events++;
          armQuiet();
          if (diag.progress.firstAt === null) diag.progress.firstAt = at;
          diag.progress.lastAt = at;
          const type = ev && typeof ev.type === 'string' ? ev.type.slice(0, 40) : '';
          if (type && !diag.progress.types.includes(type)) diag.progress.types.push(type);
          if (type === 'turn_started' || diag.progress.events === 1) { diag.turn.started = true; diag.turn.firstEventAt = at; }
          if (ev && (typeof ev.tool === 'string' || typeof ev.command === 'string')) diag.progress.toolCalls++;
          if (type === 'waiting_for_user' && diag.progress.toolCalls === 0 && !stallTimer) {
            stallTimer = setTimeout(() => {
              if (diag.progress.toolCalls > 0 || stopPoll) return;
              diag.turn.stalled = 'waiting_for_user';
              onLine(`[stalled] freebuff waited for input with no tool call for ${Math.round(freebuffStallMs / 1000)}s; stopping the turn`);
              stallDone({ structuredContent: { state: 'stalled', result: {} } });
            }, freebuffStallMs);
            if (stallTimer.unref) stallTimer.unref();
          }
          if (progressText(ev)) diag.progress.outputLines++;
        });
        // 1 Dec: three jobs hit Freebuff's 15-minute turn cap while finishing ("Clippy passes… check the
        // diff stat"). 3.1.6: the bridge refuses a "continue" turn, so the adapter watches the chat instead.
        let output = '';
        const res = await Promise.race([turn, stallP, abortP.then(() => { throw new Error('aborted'); })]);
        if (diag.turn.stalled) await stopThread();
        // A refused call (bad input, unknown session) comes back at once as a tool error with no
        // structured result: report its text instead of an empty "turn-not-started" (22 Nov).
        if (res && res.isError && !diag.turn.stalled) {
          const text = Array.isArray(res.content) ? res.content.map((c) => c && c.text).filter(Boolean).join(' ') : '';
          const detail = String(text || 'run_turn failed').slice(0, 500);
          diag.turn.error = detail;
          throw new Error(`freebuff bridge refused the turn: ${detail}`);
        }
        const resData = res && res.structuredContent ? res.structuredContent : {};
        const resResult = resData.result && typeof resData.result === 'object' ? resData.result : {};
        diag.turn.returnedAt = Date.now();
        diag.turn.state = typeof resData.state === 'string' ? resData.state : null;
        diag.turn.turnId = typeof resData.turnId === 'string' ? resData.turnId : null;
        diag.turn.completionProven = typeof resResult.completionProven === 'boolean' ? resResult.completionProven : null;
        output = String(resResult.output || '');
        if (!output) {
          // Completion is proven from a log marker; the run-state write can land
          // a few milliseconds later. Retry get_thread briefly before declaring
          // a silent turn, without hiding a genuinely empty reply.
          // Wait up to about 3 s for the final reply; only then fall back to the newest assistant text.
          let anyReply = '';
          for (let attempt = 0; attempt < 10 && !output; attempt++) {
            if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt < 4 ? 100 : 500));
            try {
              const tr = await Promise.race([
                client.callTool({ name: 'get_thread', arguments: { threadId: ids.threadId } }),
                new Promise((resolve) => { const t = setTimeout(() => resolve(null), 2000); if (t.unref) t.unref(); }),
              ]);
              const data = tr && tr.structuredContent;
              output = freebuffThreadReply(data, { finalOnly: true });
              if (!output) anyReply = freebuffThreadReply(data) || anyReply;
              if (output) diag.turn.recoveredAt = Date.now();
            } catch { /* older bridges may not expose thread history */ }
            if (!output && !anyReply && attempt >= 3) break; // nothing at all: a silent turn, not a slow flush
          }
          if (!output && anyReply) { output = anyReply; diag.turn.recoveredAt = Date.now(); diag.turn.recoveredPartial = true; }
        }
        const capped = !diag.turn.stalled && diag.turn.state === 'waiting_for_user' && diag.turn.completionProven !== true
          && diag.turn.returnedAt - diag.turn.submittedAt >= 14.5 * 60 * 1000;
        let watchedReply = false;
        if (capped && !aborted) {
          onLine("[watching] Freebuff is still working after the bridge's 15-minute wait; watching its chat for the final reply");
          watching = true;
          if (silentTimer) { clearTimeout(silentTimer); silentTimer = null; }
          const readThread = async () => {
            try {
              const tr = await Promise.race([
                client.callTool({ name: 'get_thread', arguments: { threadId: ids.threadId } }),
                new Promise((resolve) => { const t = setTimeout(() => resolve(null), 2000); if (t.unref) t.unref(); }),
              ]);
              return tr && tr.structuredContent;
            } catch { return null; }
          };
          const watchStart = Date.now();
          const before = freebuffThreadReply(await readThread(), { finalOnly: true });
          while (!aborted && !watchedReply) {
            await Promise.race([new Promise((r) => { const t = setTimeout(r, freebuffWatchMs); if (t.unref) t.unref(); }), abortP]);
            if (aborted) break;
            const reply = freebuffThreadReply(await readThread(), { finalOnly: true });
            if (reply.trim() && reply !== before) { output = reply; watchedReply = true; }
          }
          diag.turn.watchedMs = Date.now() - watchStart;
          if (watchedReply) diag.turn.watchedReplyAt = Date.now();
        }
        diag.turn.outputChars = output.length;
        if (output) onLine(output);
        else {
          // No assistant text: ask the bridge what its turn state is now. This is the
          // difference between a proven silent turn and a result read before completion.
          try {
            const pr = await Promise.race([
              client.callTool({ name: 'get_thread_progress_summary', arguments: { threadId: ids.threadId } }),
              new Promise((resolve) => { const t = setTimeout(() => resolve(null), 2000); if (t.unref) t.unref(); }),
            ]);
            const bd = pr && pr.structuredContent ? pr.structuredContent : null;
            if (bd) diag.bridge = {
              state: typeof bd.state === 'string' ? bd.state : null,
              turnState: typeof bd.turnState === 'string' ? bd.turnState : null,
              phase: typeof bd.phase === 'string' ? bd.phase : null,
              connected: typeof bd.connected === 'boolean' ? bd.connected : null,
              stale: typeof bd.stale === 'boolean' ? bd.stale : null,
              activeTool: typeof bd.activeTool === 'string' ? bd.activeTool : null,
              lastError: typeof bd.lastError === 'string' ? bd.lastError : null,
            };
          } catch { /* diagnostics must not change the job outcome */ }
          onLine('(freebuff returned no output)'); // a silent turn must be reviewable, never a clean pass
        }
        // The only evidence of the model that ran: a fingerprint of the handle in Freebuff's own chat log.
        // The same fingerprint under two requested models marks a mismatch (30 Nov).
        if (model && taskFile) {
          try {
            const fp = chatModelFingerprint({ cwd, taskFile, since: diag.taskSubmittedAt, ...(jobConfig ? { configDir: jobConfig.configDir } : {}) });
            if (fp) {
              diag.model.fingerprint = fp;
              const seen = modelWitness.check(fp, model);
              if (seen === 'mismatch') diag.model.switch = 'mismatch';
              else if (seen === 'consistent' && diag.model.switch === 'unknown') diag.model.switch = 'consistent';
            }
          } catch { /* evidence only; never changes the job */ }
        }
        const fb = (parseFreebuffUsage(screen.join('\n')) || [])[0];
        if (!diag.model.active && fb && fb.model) diag.model.active = fb.model;
        if (!diag.model.active) { try { diag.model.active = parseFreebuffModel(screen.join('\n')); } catch { /* evidence only */ } }
        if (model && diag.model.active && diag.model.switch === 'unknown') diag.model.switch = diag.model.active === model ? 'ready' : 'mismatch';
        // The footer is a plan-hours reading, not this job's spend, so it feeds the
        // shared gauge only. No per-job token or credit number is exposed.
        if (fb && typeof freebuffUsage === 'function') { try { freebuffUsage(fb); } catch { /* best effort */ } }
        // A turn stopped mid-way is not a result, even when stop_thread flushes text: 26 Nov,
        // job dca84d3f thought for 11 min without events and its half-finished reasoning
        // became a "done" summary. Fail it so Cortex reviews the files it may have half-edited.
        if (diag.turn.stalled === 'idle') {
          throw new Error(`freebuff made no progress for ${Math.round(freebuffIdleMs / 60000)} min and was stopped before it finished; its edits may be partial`);
        }
        // The turn came back while Freebuff was still mid-task (30 Nov, job d3184730: its 600 s cargo
        // command timed out and its "Now let me run the test suite" became a done summary). Every
        // finished turn in the logs reports completed with completionProven true.
        if (!watchedReply && diag.turn.state === 'waiting_for_user' && diag.turn.completionProven !== true) {
          // The end of the output, not the start: 30 Nov job 166e827a quoted the first line of 19k characters.
          const flat = output.replace(/\s+/g, ' ').trim();
          const said = flat.length > 160 ? `…${flat.slice(-160)}` : flat;
          const ran = diag.turn.returnedAt && diag.turn.submittedAt ? diag.turn.returnedAt - diag.turn.submittedAt : 0;
          // Freebuff ends any turn at 15 min (166e827a ran 901 s): say so, so Cortex splits the task instead of re-sending it whole.
          const why = ran >= 14.5 * 60 * 1000 ? 'hit its 15-minute turn limit mid-task' : 'stopped mid-task waiting for input';
          const err = new Error(`freebuff ${why}${said ? ` (last words: "${said}")` : ''}; it did not finish and its edits may be partial${ran >= 14.5 * 60 * 1000 ? '. Split the task into smaller jobs' : ''}`);
          err.capped = capped; // the job timeout ended the watch: report the cap, not "aborted"
          throw err;
        }
        return { result: output, unrestricted: true, usageStatus: 'unavailable', diagnostics: diag };
      } catch (e) {
        diag.error = e && e.message ? String(e.message).slice(0, 500) : String(e).slice(0, 500);
        if (aborted && !(e && e.capped)) throw new Error('aborted');
        if (e && typeof e === 'object') e.diagnostics = diag;
        throw e;
      } finally {
        stopPoll = true;
        if (stallTimer) clearTimeout(stallTimer);
        if (tailTimer) clearInterval(tailTimer);
        if (silentTimer) clearTimeout(silentTimer);
        signal.removeEventListener('abort', onAbort);
        try { await client.close(); } catch { /* best effort */ }
        if (jobConfig) jobConfig.cleanup();
        if (taskFile) { try { fs.rmSync(taskFile, { force: true }); } catch { /* best effort */ } }
      }
    },
  };

  // llama-server on this PC (OpenAI-compatible). Text in, text out: no files, no powers, no key.
  const localLlmAdapter = {
    async run({ task, mode, powers = [], signal, onLine }) {
      if (mode === 'edit') throw new Error('local-llm is read-only');
      if (powers.length) throw new Error('local-llm has no powers');
      const base = localLlm();
      if (!base) throw new Error('llama-server is not reachable; start it or set its URL in Settings');
      const { text, usage: u } = await require('./local-llm').localChat({ base, fetch: fetchImpl, signal, messages: [{ role: 'user', content: task }] });
      if (!text) throw new Error('local-llm returned an empty response');
      onLine(text);
      return { result: text, readOnly: true, usage: {
        ...(Number.isFinite(u.prompt_tokens) ? { inputTokens: u.prompt_tokens } : {}),
        ...(Number.isFinite(u.completion_tokens) ? { outputTokens: u.completion_tokens } : {}),
      } };
    },
  };

  return { ...apiAdapters, 'local-llm': localLlmAdapter, 'claude-sonnet': claude('sonnet'), 'claude-haiku': claude('haiku'), codex, antigravity, copilot, freebuff, ...(cortexRemote ? { 'cortex-remote': cortexRemote } : {}) };
}

// Installed is not signed in: a new user's Claude or Codex showed as ready until its first job failed.
// Who pays for a signed-in CLI: the user's own plan, or an API key billed per use. Only these fixed words leave
// the answer, never the account. subscriptionType is not in the CLI's documentation, so it may be missing.
function claudeAccount(out) {
  const method = (/"authMethod"\s*:\s*"([^"]*)"/.exec(out) || [])[1];
  if (method === 'api_key' || method === 'api_key_helper') return 'API key (billed per use)';
  if (method === 'third_party') return 'cloud provider';
  const plan = (/"subscriptionType"\s*:\s*"(pro|max|ultra|team|enterprise)"/i.exec(out) || [])[1];
  if (plan) return `Claude ${plan[0].toUpperCase()}${plan.slice(1).toLowerCase()} plan`;
  return method === 'claude.ai' || method === 'oauth_token' ? 'Claude plan' : '';
}
const codexAccount = (out) => (/using ChatGPT/i.test(out) ? 'ChatGPT plan' : /using an API key/i.test(out) ? 'API key (billed per use)' : '');
const SIGN_IN_CHECKS = Object.freeze([
  { name: 'claude', args: ['auth', 'status'], workers: ['claude-sonnet', 'claude-haiku'], yes: /"loggedIn"\s*:\s*true/, no: /"loggedIn"\s*:\s*false/, account: claudeAccount },
  { name: 'codex', args: ['login', 'status'], workers: ['codex'], yes: /^Logged in/m, no: /^Not logged in/m, account: codexAccount },
]);

// Which executable proves each worker is installed. Runs "<cmd> --version" once, in the background; never gets task text.
// Only a missing executable (ENOENT) marks a worker unavailable: a non-zero exit still means it is installed.
function probeWorkers({
  execFile = childProcess.execFile, resolve = resolveCommand, exists = (p) => fs.existsSync(p), codexFallback = CODEX_FALLBACK, timeoutMs = 10000,
  hasGroqKey = () => false, hasApiKey = null, localLlmUp = null, platform = process.platform, comspec = process.env.ComSpec, launch = launchSpec,
  // onSignIn(worker, signedIn): called only on a clear yes or no. hasSavedKey(worker): a key saved in Cortex replaces the CLI's login.
  onSignIn = null, hasSavedKey = () => false, env = undefined,
} = {}) {
  const cmds = { 'claude-sonnet': 'claude', 'claude-haiku': 'claude', codex: 'codex', antigravity: 'agy', copilot: 'copilot', freebuff: 'freebuff-mcp' };
  const status = {}; // worker -> { available, version? }
  const accounts = {}; // worker -> what its CLI is signed in with, '' when unknown
  // API workers have no executable: a configured key is the only proof they can run.
  for (const id of API_WORKER_IDS) {
    try {
      const usable = hasApiKey ? !!hasApiKey(id) : id === 'groq' ? !!hasGroqKey() : false;
      status[id] = usable ? { available: true } : { available: false, reason: `missing credential: ${id} key` };
    } catch { status[id] = { available: false, reason: 'probe failure: key check threw' }; }
  }
  const commandFor = (name) => {
    const command = resolve(name);
    return name === 'codex' && (command === 'codex' || /\.(cmd|bat)$/i.test(command)) && exists(codexFallback) ? codexFallback : command;
  };
  const checkSignIns = () => Promise.all((onSignIn ? SIGN_IN_CHECKS : []).map((c) => new Promise((done) => {
    const tell = (v, account = '') => { for (const w of c.workers) { accounts[w] = v ? account : ''; try { onSignIn(w, v); } catch { /* display only */ } } done(); };
    try {
      if (hasSavedKey(c.workers[0])) return tell(true, 'API key saved in Cortex (billed per use)');
      if (status[c.workers[0]] && status[c.workers[0]].available === false) return done();
      const spec = launch(commandFor(c.name), c.args, { platform, comspec: comspec || 'cmd.exe', exists });
      // The answer can name the account: it is matched here and never kept or logged. Codex answers on stderr.
      execFile(spec.command, spec.args, { timeout: timeoutMs, windowsHide: true, ...(env ? { env } : {}), ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) }, (err, stdout, stderr) => {
        const out = `${stdout || ''}\n${stderr || ''}`;
        if (c.no.test(out)) tell(false); else if (c.yes.test(out)) tell(true, c.account(out)); else done(); // an older CLI without the command: unknown
      });
    } catch { done(); }
  })));
  // Re-run after a new user installs a CLI (Settings, Setup check, Check again), so no restart is needed.
  const run = () => Promise.all(Object.entries(cmds).map(([worker, name]) => new Promise((done) => {
    const command = commandFor(name);
    try {
      const spec = launch(command, ['--version'], { platform, comspec: comspec || 'cmd.exe', exists });
      execFile(spec.command, spec.args, { timeout: timeoutMs, windowsHide: true, ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) }, (err, stdout) => {
        status[worker] = err && (err.code === 'ENOENT' || err.code === 'EACCES')
          ? { available: false, reason: `missing binary: ${name}${err.code === 'EACCES' ? ' (permission denied)' : ''} (${spec.command})${name === 'codex' ? `; fallback ${exists(codexFallback) ? 'found' : 'not found'} at ${codexFallback}` : ''}` }
          : { available: true, version: String(stdout || '').trim().split(/\r?\n/)[0].slice(0, 80) };
        done();
      });
    } catch (e) { status[worker] = { available: false, reason: `probe failure: ${e && e.message ? e.message : name}` }; done(); }
  }))).then(checkSignIns);
  const ready = run();
  // local-llm has no executable: llama-server answering /health (checked every 30 s) is the proof.
  const localUp = (w) => w === 'local-llm' && typeof localLlmUp === 'function';
  return {
    status, ready, recheck: run, checkSignIns, accountFor: (w) => accounts[w] || '',
    isAvailable: (w) => (localUp(w) ? !!localLlmUp() : !status[w] || status[w].available !== false),
    reasonFor: (w) => (localUp(w) ? (localLlmUp() ? '' : 'llama-server not reachable') : (status[w] && status[w].reason) || ''),
  };
}

// `freebuff` prompts before loading a repository's .agents files. The bridge has
// no input channel for that prompt and hardcodes `--cwd`, so a job that needs the
// Cortex-generated .agents/mcp.json can never become ready. A tiny .cmd shim is
// the one supported injection point (FREEBUFF_CLI_PATH); it is created only when
// .agents contains no configuration except Cortex's own placeholder entry.
// The installed CLI binary, not the npm `freebuff` launcher. The launcher keeps its binary in
// os.homedir()/.config/manicode and ignores FREEBUFF_CONFIG_DIR, so under a job's own USERPROFILE it found
// no binary and downloaded all 124 MB into the throw-away home on every job (100 folders, 5.4 GB by
// 26 Nov). A download slower than freebuff-mcp's 12 s start window was FREEBUFF_CLI_NOT_READY.
function installedFreebuff({ configDir = null, homeDir = os.homedir(), fsModule = fs, platform = process.platform } = {}) {
  const name = platform === 'win32' ? 'freebuff.exe' : 'freebuff';
  for (const dir of [configDir, path.join(homeDir, '.config', 'manicode')].filter(Boolean)) {
    const file = path.join(dir, name);
    try { if (fsModule.statSync(file).isFile()) return file; } catch { /* next */ }
  }
  return null;
}

function freebuffTrustShim(cwd, { resolve = resolveCommand, tmpdir = os.tmpdir(), fsModule = fs, jobHome = null, configDir = null, homeDir = os.homedir(), platform = process.platform } = {}) {
  const dir = path.join(cwd, '.agents');
  let names;
  try { names = fsModule.readdirSync(dir); } catch (e) {
    if (e && e.code === 'ENOENT') {
      if (!jobHome) return null; // no .agents: the CLI does not prompt
      names = [];
    } else throw e;
  }
  if (names.length && (names.length !== 1 || names[0] !== 'mcp.json')) {
    return { error: 'Freebuff needs repository trust for .agents; Cortex will not auto-trust extra agent files' };
  }
  let config = null;
  if (names.length) {
    try { config = JSON.parse(fsModule.readFileSync(path.join(dir, 'mcp.json'), 'utf8')); }
    catch { return { error: 'Freebuff needs repository trust for .agents/mcp.json; it is not valid JSON' }; }
    const servers = config && config.mcpServers;
    const cortex = servers && typeof servers === 'object' && !Array.isArray(servers) ? servers.cortex : null;
    const onlyCortex = servers && typeof servers === 'object' && !Array.isArray(servers) && Object.keys(servers).length === 1 && cortex;
    const managed = onlyCortex && cortex.type === 'http' && typeof cortex.url === 'string' &&
      cortex.headers && cortex.headers.Authorization === 'Bearer $CORTEX_MCP_TOKEN';
    if (!managed) {
      return { error: 'Freebuff needs repository trust for .agents; Cortex will not auto-trust agent files it did not write' };
    }
  }
  const cli = installedFreebuff({ configDir, homeDir, fsModule, platform }) || resolve('freebuff');
  const file = path.join(tmpdir, `cortex-freebuff-trust-${process.pid}-${crypto.randomBytes(4).toString('hex')}.cmd`);
  const batchValue = (v) => String(v).replace(/%/g, '%%').replace(/"/g, '""');
  const envLines = jobHome
    ? `set "USERPROFILE=${batchValue(jobHome)}"\r\nset "HOME=${batchValue(jobHome)}"\r\n${configDir ? `set "FREEBUFF_CONFIG_DIR=${batchValue(configDir)}"\r\n` : ''}`
    : '';
  const trust = names.length ? '--trust-agents ' : '';
  fsModule.writeFileSync(file, `@echo off\r\n${envLines}"${batchValue(cli)}" ${trust}%*\r\n`, { mode: 0o700 });
  let removed = false;
  return { file, remove() { if (!removed) { removed = true; try { fsModule.rmSync(file, { force: true }); } catch { /* best effort */ } } } };
}

// Real Freebuff client: MCP SDK over stdio to `freebuff-mcp serve` (pty mode, project root = cwd).
async function createFreebuffClient(cwd, env = process.env, platform = process.platform, resolve = resolveCommand, { jobHome = null, configDir = null, cortexToken = null } = {}) {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const shim = freebuffTrustShim(cwd, { resolve, jobHome, configDir });
  if (shim && shim.error) throw new Error(shim.error);
  const launch = launchSpec(resolve('freebuff-mcp'), ['serve'], { platform });
  const transport = new StdioClientTransport({
    command: launch.command,
    args: launch.args,
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    env: paneEnv(env, { FREEBUFF_MCP_CLI_MODE: 'pty', FREEBUFF_PROJECT_ROOT: cwd, ...(shim ? { FREEBUFF_CLI_PATH: shim.file } : {}), ...(cortexToken ? { CORTEX_MCP_TOKEN: cortexToken } : {}) }, platform),
    cwd,
  });
  const client = new Client({ name: 'cortex-jobs', version: '1.0.0' });
  try { await client.connect(transport); } catch (e) { if (shim) shim.remove(); throw e; }
  if (shim) {
    const close = client.close.bind(client);
    client.close = async (...args) => { try { return await close(...args); } finally { shim.remove(); } };
  }
  return client;
}

// One structured source shared with the renderer. A model marked selectable: false
// stays in the guide so Cortex can explain why it is excluded.
const FREEBUFF_MODEL_GUIDE = Object.freeze(MODEL_GUIDE.models);
const FREEBUFF_MODELS = Object.freeze(FREEBUFF_MODEL_GUIDE.filter((m) => m.selectable !== false).map((m) => m.name));
const FREEBUFF_MODEL_NOTES = 'See modelGuide for bestFor, avoidFor, cost, edit reliability and daily limits; one-session models have extra restrictions.';

// Deterministic choice when Cortex omits model: keep strong code work on the
// guide's edit default, and use its read default for review-style reads.
function pickFreebuffModel({ task = '', mode = 'read', model } = {}) {
  if (model) {
    if (!FREEBUFF_MODELS.includes(model)) throw new Error(`unknown Freebuff model: ${model}`);
    return model;
  }
  const defaultFor = (m) => FREEBUFF_MODEL_GUIDE.find((x) => Array.isArray(x.defaultFor) && x.defaultFor.includes(m));
  if (mode === 'read' && /\b(review|summar\w*|scan|search|audit|explain|list|inspect)\b/i.test(String(task))) return (defaultFor('read') || {}).name || 'GLM 5.3 Flash';
  return (defaultFor('edit') || {}).name || 'DeepSeek V4.1 Flash';
}

// Freebuff CLI connectors the user approved in its own config: names and tool names only, never credentials or descriptions.
function readFreebuffConnectors({ file = path.join(os.homedir(), '.freebuff', 'mcp.json'), max = 12 } = {}) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const servers = j && j.servers && typeof j.servers === 'object' && !Array.isArray(j.servers) ? Object.entries(j.servers) : [];
  const out = [];
  for (const [key, v] of servers) {
    if (!v || typeof v !== 'object' || v.enabled === false) continue;
    const name = typeof v.configKey === 'string' && v.configKey.trim() ? v.configKey.trim() : key;
    const tools = Array.isArray(v.allowedTools) ? v.allowedTools.filter((t) => typeof t === 'string') : [];
    out.push({ name: name.slice(0, 60), tools: tools.slice(0, 20).map((t) => t.slice(0, 80)) });
  }
  return out.slice(0, max);
}

module.exports = { ANTIGRAVITY_MODELS, ANTIGRAVITY_DEFAULT_MODEL, ANTIGRAVITY_MODEL_GUIDE, writeTaskFile, TASK_FILE_MIN, COPILOT_TIERS, copilotTierRefusal, FREEBUFF_MODELS, FREEBUFF_MODEL_GUIDE, FREEBUFF_MODEL_NOTES, COPILOT_MODELS, COPILOT_MODEL_GUIDE, GROQ_MODELS, GROQ_DEFAULT_MODEL, API_WORKERS, API_WORKER_IDS, pickFreebuffModel, readFreebuffConnectors, runCli, createAdapters, createFreebuffClient, freebuffTrustShim, freebuffThreadReply, probeWorkers };

/** Model ids in `copilot help config` that the tiers miss, and tier ids the CLI no longer lists. */
function copilotModelDrift(helpText) {
  const block = /`model`:[\s\S]*?(?=\n\s*`[a-zA-Z]+`:)/.exec(String(helpText || ''));
  if (!block) return null;
  const listed = [...block[0].matchAll(/^\s*-\s*"([a-z0-9.-]+)"/gm)].map((m) => m[1]);
  if (!listed.length) return null;
  const known = new Set(Object.values(COPILOT_TIERS).flat().filter((m) => m !== 'auto'));
  return { added: listed.filter((m) => !known.has(m) && m !== 'gpt-6.1-sol' && m !== 'claude-opus-4.8-fast'), removed: [...known].filter((m) => !listed.includes(m)) };
}
module.exports.copilotModelDrift = copilotModelDrift;
