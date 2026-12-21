'use strict';
const { ENGINES } = require('./workers');
const { COPILOT_MODELS, ANTIGRAVITY_MODELS } = require('./job-adapters');
const { API_WORKERS, apiWorker, API_WORKER_IDS, recognizeKey, freeLlmApiPort: defaultFreeLlmApiPort, apiChat: defaultApiChat } = require('./api-workers');
const { workerPowers, allowedCommandsStatus, writeAllowedCommands, createApprovedCommands } = require('./powers');
const { connectorCapabilities } = require('./connectors');
const { tailscaleCheck } = require('./tailscale-check');

const isStr = (v) => typeof v === 'string' && v.length > 0 && v.length < 256;
const TASK_ID_RE = /^tsk_[a-f0-9]{12}$/;
const TASK_PATCH_KEYS = new Set(['title', 'description', 'acceptanceCriteria', 'planStep', 'dependencyIds']);
const taskId = (v) => (typeof v === 'string' && TASK_ID_RE.test(v) ? v : null);
const taskText = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
const taskList = (v, max, itemMax) => (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.trim() && x.length <= itemMax));
const emptyTaskState = { summary: { ready: 0, running: 0, blocked: 0, awaiting_review: 0, completed: 0, total: 0, archived: 0 }, tasks: [], recent: [] };
const isDim = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
const FLUSH_MS = 16;
const OUTPUT_TAIL = 262144;

/**
 * Every handler validates its arguments and no-ops on bad shapes instead of throwing.
 * `showOpenDialog` (main-process folder dialog) and `schedule` are injected for tests.
 */
// History belongs to a project: jobs recorded for another project stay out of this one's Brain and Recent.
// Jobs from before 2.9.1 carry no project and are shown everywhere.
const normPath = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const samePath = (a, b) => normPath(a) === normPath(b);
// One line for Cortex about a plan step that waits on the user. The text is typed into the Cortex
// pane, so it is flattened to a single printable line first.
const oneLine = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/ +/g, ' ').trim().slice(0, max);
// What Cortex may still not decide alone, even when asked to (decisions.js NEVER_AUTO).
const KEEP_FOR_USER = 'pushing, deleting, spending money or credits beyond the normal plan, anything outside the project folder, a new power, or something only they can do (for example open an app on their machine)';

function planStepLine({ step, reply = '', mode = '', userName = 'The user' }) {
  const s = oneLine(step, 300);
  const r = oneLine(reply, 600);
  // 13 Nov: terse plan notes were hard to answer; the user can hand them back to Cortex.
  if (mode === 'decide-all') {
    return `[plan] ${userName} asks you to settle every open plan step that waits on them yourself. For each: use what you know of the whole project, pick what you would recommend, act on it, and tick or rewrite the line in .cortex/plan.md. Then tell ${userName} in one short line per step what you chose and why. Only steps that involve ${KEEP_FOR_USER} still go to ${userName}, as an ask_decision card written in plain words.`;
  }
  if (!s) return null;
  if (mode === 'decide') {
    return `[plan] ${userName} asks you to decide the plan step "${s}" yourself. Use what you know of the whole project, pick what you would recommend, act on it, tick or rewrite the line in .cortex/plan.md, and tell ${userName} in one short line what you chose and why. If it involves ${KEEP_FOR_USER}, make it an ask_decision card in plain words instead.`;
  }
  return r
    ? `[plan] ${userName} answered the plan step "${s}": ${r}. Act on it now and update .cortex/plan.md.`
    : `[plan] ${userName} wants a decision card for the plan step "${s}". Call ask_decision for it now: a question in plain words someone who has not read the plan understands (what it is and why it matters, no job ids), 2 to 4 short options and your recommendation. Do the same for every other open step that waits on ${userName}.`;
}

/** 3.1.6 chat v2: `git ls-files` for the @ picker, tracked plus untracked, without ignored files. */
const defaultGitLsFiles = (cwd) => new Promise((resolve, reject) => {
  require('node:child_process').execFile('git', ['ls-files', '-co', '--exclude-standard'], { cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
    (err, out) => (err ? reject(err) : resolve(out)));
});

/** Fuzzy match on path: file name first, then path, then letters in order; shorter paths win ties. Top 20. */
function rankFiles(files, query) {
  const q = query.trim().toLowerCase().replace(/\\/g, '/');
  if (!q) return files.slice(0, 20);
  const score = (f) => {
    const p = f.toLowerCase(); const name = p.slice(p.lastIndexOf('/') + 1);
    if (name === q || name.replace(/\.[^.]*$/, '') === q) return -0.5; // "shadow" -> shadow.rs before shadow-draft.md
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    if (p.includes(q)) return 2;
    let i = 0; for (const c of p) if (c === q[i]) i++;
    return i === q.length ? 3 : -1;
  };
  return files.map((f) => [f, score(f)]).filter(([, s]) => s > -1)
    .sort((a, b) => a[1] - b[1] || a[0].length - b[0].length || a[0].localeCompare(b[0])).slice(0, 20).map(([f]) => f);
}

const jobsForProject = (list, here) => list.filter((j) => !j.project || !here || samePath(j.project, here));

function registerIpc({
  ipcMain, session, projects, workers, ptyManager, send, showOpenDialog,
  getCortexMcp = () => null,
  readMemory = async () => null,
  freebuffModels = [], openExitLog = null,
  autopilot = null, ha = null, haRemote = null, phone = null, phonePush = null, haVoice = null, haTools = null, llm = null, gemini = null, runner = null, runs = null, cli = null, updates = null, setup = null, migration = null, cortexEngine = null, profile = null, debugTrace = null, saveDebug = null, openDebugLogs = null, openDebugFile = null, debugBundle = null, saveDebugBundle = null,  readPlan = async () => null, readSummary = async () => null, listEvidence = () => [], listEvidenceRuns = () => [], recheckWorkers = async () => {}, netsys = null, cortexChat = null, assistant = null, neuralVoice = null, orb = null, setVoiceState = () => {}, voice = null, readCortexDoc = async () => null, listCards = () => [], openEvidence = async () => ({ error: 'unavailable' }), getProjectPath = null, telemetry = null, allowedApproved = null,
  refreshUsage = null, clock = () => Date.now(),
  isTrustedSender = () => false,
  isAvailable = () => true, workerProbeReason = () => '', workerAccount = () => '', decisions = null, freshCortex = null, editorControl = null, cortexKey = null, openaiKey = null, haActions = null,
  groqKeys = null, groqSummaryStore = null, apiWorkerKeys = null, apiWorkerSettings = null, setApiWorkerEnabled = null,
  refreshConnectors = null, onApiWorkerConfigured = null, apiAuth = null, apiChat = defaultApiChat, freeLlmApiPort = defaultFreeLlmApiPort, delegateJournal = null, appInfo = null,
  tasks = null,
  installer = null, rescanInventory = () => {},
  schedule = (fn) => setTimeout(fn, FLUSH_MS),
  clipboard = null,
  fileDiff = null,
  onInstall = null,
  gitLsFiles = defaultGitLsFiles,
  shell = null,
}) {
  const pending = new Map(); // paneId -> string
  const handle = (ch, fn) => ipcMain.handle(ch, async (e, ...args) => {
    if (!isTrustedSender(e)) return null;
    try { return await fn(...args); } catch (e) { return { error: e && e.message ? String(e.message) : 'failed' }; }
  });

  handle('project:list', () => projects.list());
  handle('project:add', async () => {
    const r = await showOpenDialog({ properties: ['openDirectory'] });
    if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return null;
    return projects.add(r.filePaths[0]);
  });
  handle('project:load', (id) => {
    if (!isStr(id)) return null;
    pending.clear(); // old panes' unflushed output must not reach the new session
    return session.load(id);
  });
  handle('session:current', () => {
    const c = session.current();
    return c ? { project: c.project, panes: c.panes.map((p) => ({ ...p, state: ptyManager.state(p.paneId) })), workers: c.workers } : null;
  });
  // user-initiated manual terminal for one enabled worker; launch details stay in main
  handle('telemetry:get', () => (telemetry && typeof telemetry.snapshot === 'function' ? telemetry.snapshot() : null));
  handle('app:info', () => {
    const base = typeof appInfo === 'function' ? appInfo() : null;
    if (!base || !base.version || !base.dataDir) return { error: 'app info unavailable' };
    let projectPath = null;
    try { projectPath = session && typeof session.allowedCwd === 'function' ? session.allowedCwd() : null; } catch { projectPath = null; }
    return { version: String(base.version), dataDir: String(base.dataDir), projectPath: projectPath || null, packaged: !!base.isPackaged, dev: !base.isPackaged };
  });
  handle('pane:open', (id) => {
    if (!isStr(id)) return null;
    // local-llm runs over HTTP to llama-server; it has no terminal of its own.
    // The error names the worker: a bare "unknown worker" banner (26 Nov) did not say which click caused it.
    if (id === 'local-llm') return { error: 'Local LLM has no terminal: it runs through llama-server (Settings, Local LLM)' };
    const w = workers.find((x) => x.id === id);
    if (!w) return { error: `unknown worker: ${id.slice(0, 40)}` };
    if (!w.enabled) return { error: `${w.label || id} has no terminal: it is not enabled in Settings, Workers` };
    return session.openWorkerPane(id);
  });
  // display fields only: launch commands/env stay in main
  // display/read-model fields only: launch commands and environment stay in main
  const listWorkers = () => Promise.all(workers.map(async (w) => {
    const api = apiWorker(w.id);
    const failed = !!(apiAuth && apiAuth.has(w.id));
    const reason = failed ? (apiAuth.reason(w.id) || 'auth failed: replace key') : (workerProbeReason(w.id) || w.reason || '');
    let caps = { supportsUnreal: false, unrealConnected: null, connectors: [] };
    try { caps = await connectorCapabilities(w.id, { cwd: getProjectPath(), cortexMcp: getCortexMcp() }); } catch { /* capability read must not hide the worker */ }
    return { id: w.id, label: w.label, enabled: w.enabled, available: !!isAvailable(w.id),
      strengths: Array.isArray(w.strengths) ? w.strengths : [], powers: workerPowers(w.id),
      supportsUnreal: !!caps.supportsUnreal, unrealConnected: caps.unrealConnected ?? null,
      supportsBlender: !!caps.supportsBlender, blenderConnected: caps.blenderConnected ?? null,
      connectors: Array.isArray(caps.connectors) ? caps.connectors : [],
      ...(w.id === 'freebuff' ? { connectorPolicy: 'requested powers only' } : {}),
      ...(failed ? { authFailed: true } : {}), ...(reason ? { reason } : {}), ...(workerAccount(w.id) ? { account: workerAccount(w.id) } : {}),
      ...(w.model ? { model: w.model } : {}), ...(api ? { apiOnly: true } : {}),
      ...(w.id === 'freebuff' ? { models: freebuffModels } : {}),
      ...(w.id === 'copilot' ? { models: [...COPILOT_MODELS] } : {}),
      ...(w.id === 'antigravity' ? { models: [...ANTIGRAVITY_MODELS] } : {}),
      ...(api ? { models: [...api.models] } : {}) };
  }));
  handle('workers:list', listWorkers);
  handle('workers:recheck', async () => { try { await recheckWorkers(); } catch { /* keep the last result */ } return listWorkers(); });
  // Clear capability/reachability cache before listing so a config repair is visible immediately.
  handle('connectors:refresh', async () => {
    if (typeof refreshConnectors === 'function') await refreshConnectors();
    return listWorkers();
  });
  // collector re-checks the name against its current listing; regex here rejects separators early
  handle('memory:read', (name) => (typeof name === 'string' && /^[\w.-]+\.md$/.test(name) && name.length < 256 ? readMemory(name) : null));
  if (installer) {
    // Local sources come only from the main-process dialog; the project is the one main has open.
    const NAME = /^[A-Za-z0-9_-]{1,64}$/;
    const after = async (r) => {
      try { rescanInventory(); } catch { /* the next poll picks it up */ }
      try { if (typeof refreshConnectors === 'function') await refreshConnectors(); } catch { /* best effort */ }
      return r;
    };
    const strMap = (o, max) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length <= 50
      && Object.entries(o).every(([k, v]) => k.length <= 128 && typeof v === 'string' && v.length <= max);
    // Installs and removals go to the Cortex trace (30 Nov: a failed skill install left no record).
    // What was done and how it ended; never keys, values or the pasted snippet.
    const logged = async (info, fn) => {
      const say = (r) => { try { if (onInstall) onInstall({ ...info, ok: !(r && r.error), ...(r && r.name ? { name: String(r.name).slice(0, 80) } : {}), ...(r && r.error ? { error: String(r.error).slice(0, 200) } : {}) }); } catch { /* trace is best effort */ } };
      try { const r = await fn(); say(r); return r; } catch (e) { say({ error: e && e.message ? e.message : 'failed' }); throw e; }
    };
    const urlLabel = (u) => { try { const x = new URL(u); return `${x.host}${x.pathname}`.slice(0, 200); } catch { return 'invalid url'; } };
    handle('inventory:pickSkill', async (kind) => {
      if (kind !== 'folder' && kind !== 'zip') return { error: 'choose folder or zip' };
      const r = await showOpenDialog(kind === 'folder'
        ? { title: 'Choose a skill folder (with SKILL.md)', properties: ['openDirectory'] }
        : { title: 'Choose a skill .zip', properties: ['openFile'], filters: [{ name: 'Zip', extensions: ['zip'] }] });
      if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return null;
      return logged({ action: 'add-skill', source: kind }, async () => after(await installer.addSkill({ source: r.filePaths[0] })));
    });
    handle('inventory:addSkillUrl', async (url) => {
      if (typeof url !== 'string' || url.length > 2048 || !/^https:\/\//i.test(url)) return { error: 'Use an https git URL' };
      return logged({ action: 'add-skill', source: 'git', url: urlLabel(url) }, async () => after(await installer.addSkill({ source: url })));
    });
    handle('inventory:removeSkill', async (name) => (typeof name === 'string' && NAME.test(name) ? logged({ action: 'remove-skill', name }, async () => after(installer.removeSkill(name))) : { error: 'invalid skill name' }));
    handle('inventory:addMcp', async (v) => {
      if (!v || typeof v.snippet !== 'string' || v.snippet.length > 20000) return { error: "Paste one MCP server's JSON" };
      if (v.name !== undefined && v.name !== '' && (typeof v.name !== 'string' || !NAME.test(v.name))) return { error: 'invalid server name' };
      if (v.secrets !== undefined && (!Array.isArray(v.secrets) || v.secrets.length > 50 || !v.secrets.every((x) => typeof x === 'string' && x.length <= 128))) return { error: 'invalid secrets list' };
      if (v.keys !== undefined && !strMap(v.keys, 4096)) return { error: 'invalid keys' };
      return logged({ action: 'add-mcp' }, async () => { const r = installer.addMcp({ snippet: v.snippet, name: v.name || undefined, secrets: v.secrets || [], keys: v.keys || {} }); return after({ name: r.name, vars: r.vars }); });
    });
    handle('inventory:removeMcp', async (name) => (typeof name === 'string' && NAME.test(name) ? logged({ action: 'remove-mcp', name }, async () => after(installer.removeMcp(name))) : { error: 'invalid server name' }));
    handle('inventory:setMcpKey', async (v) => {
      if (!v || typeof v.server !== 'string' || !NAME.test(v.server) || typeof v.var !== 'string' || v.var.length > 64 || typeof v.value !== 'string' || v.value.length > 4096) return { error: 'invalid key' };
      installer.setMcpKey({ server: v.server, var: v.var, value: v.value });
      return after({ ok: true });
    });
    handle('inventory:installed', async () => ({ skills: installer.installedSkills(), mcp: installer.installedMcp(), project: !!(typeof getProjectPath === 'function' && getProjectPath()) }));
  }
  // token goes in once and only status/host come back; error text is generic or from our own validators
  const pick = (r) => ({ status: r.status, host: r.host ?? null, last4: r.last4 ?? null, url: r.url ?? null });
  const isUrl = (v) => typeof v === 'string' && v.length > 0 && v.length <= 2048;
  if (ha) {
    handle('ha:configure', async (v) => {
      if (!v || !isUrl(v.url) || typeof v.token !== 'string' || v.token.length < 1 || v.token.length > 512) return { error: 'invalid url or token' };
      const r = pick(await ha.configure({ url: v.url, token: v.token }));
      if (haActions) haActions.restart();
      return r;
    });
    handle('ha:clear', async () => { const r = pick(await ha.clear()); if (haActions) haActions.restart(); return r; });
    // Phone notify services HA knows (notify.mobile_app_*), so the user picks instead of typing.
    handle('ha:notify-services', async () => {
      const r = await ha.call('GET', 'services');
      if (!r || r.status !== 200 || !Array.isArray(r.json)) return { error: 'Could not list Home Assistant services' };
      const notify = r.json.find((d) => d && d.domain === 'notify');
      return { services: Object.keys((notify && notify.services) || {}).filter((n) => /^mobile_app_/.test(n)).sort() };
    });
    handle('ha:actions-status', () => ({ state: haActions ? haActions.status() : 'off' }));
    handle('ha:status', () => { const i = ha.info(); return { ...pick(i), ...(i.lastPush ? { lastPush: i.lastPush } : {}), ...(i.lastSensor ? { lastSensor: i.lastSensor } : {}) }; });
    // notify service name only (never the token); setNotifyService validates the name
    handle('ha:notify-get', () => ({ service: ha.notifyService() }));
    // A sample decision push with option buttons; nothing is answered when a button is tapped.
    handle('ha:notify-test', async () => {
      const { decisionPush } = require('./decision-push');
      const p = decisionPush({ id: 'D-0', question: 'Test from Cortex: do the buttons show?', recommended: '1', blocking: false, options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }] });
      return { sent: await ha.notify(p.title, p.message, p.data).catch(() => false), service: ha.notifyService(), last: ha.info().lastPush };
    });
    handle('ha:notify-set', (name) => {
      if (typeof name !== 'string' || name.length > 100) return { error: 'invalid service' };
      const service = ha.setNotifyService(name);
      if (haActions) haActions.restart();
      return { service };
    });
  }
  if (haRemote) {
    handle('ha:remote-get', () => haRemote.info());
    // enabled (boolean) and entity (validated in setEntity); no command text ever crosses this channel
    handle('ha:remote-set', (v) => {
      if (!v || typeof v !== 'object') return { error: 'invalid settings' };
      try {
        if (typeof v.entity === 'string') haRemote.setEntity(v.entity);
        if (typeof v.enabled === 'boolean') haRemote.setEnabled(v.enabled);
        return haRemote.info();
      } catch (e) { return { error: e.message }; }
    });
  }
  if (phone) {
    handle('phone:get', () => phone.info());
    handle('phone:set', (v) => (v && typeof v.enabled === 'boolean' ? phone.setEnabled(v.enabled) : { error: 'invalid settings' }));
    // The code is shown once in Settings; the phone types it. Tokens never cross IPC.
    handle('phone:code', () => (phone.info().running ? phone.newCode() : { error: 'Turn the phone link on first.' }));
    handle('phone:revoke', (id) => (isStr(id) ? (phone.revoke(id), phone.info()) : { error: 'invalid device' }));
    // 3.1.7: read-only setup check for Settings > Phone (is Tailscale installed and serving the phone port?).
    handle('phone:tailscale', () => tailscaleCheck({ port: phone.info().port }).catch((e) => ({ error: String(e && e.message || e).slice(0, 200) })));
    // 3.1.6 phone app: one fixed alert to every phone with alerts on (Settings, "Send a test alert").
    if (phonePush) {
      handle('phone:test-alert', async () => {
        if (!phonePush.devicesWithPush().length) return { error: 'No phone has alerts on. Open Cortex on the phone and tap Turn on alerts.' };
        const sent = await phonePush.notify({ id: 'test', kind: 'attention', title: 'Test alert from Cortex' });
        return sent ? { sent } : { error: 'The push service did not take the alert. Turn alerts off and on again on the phone.' };
      });
    }
  }
  if (haVoice && haTools) {
    // Home Assistant voice (Wyoming) and read-only tools: on/off only; the tools URL carries its secret path.
    const haServices = () => ({ voice: haVoice.info(), tools: haTools.info() });
    handle('ha:services-get', () => haServices());
    handle('ha:services-set', async (v) => {
      if (!v || typeof v !== 'object') return { error: 'invalid settings' };
      if (typeof v.voice === 'boolean') await haVoice.setEnabled(v.voice);
      if (typeof v.tools === 'boolean') await haTools.setEnabled(v.tools);
      return haServices();
    });
    handle('ha:tools-new-url', () => { haTools.newSecret(); return haServices(); });
  }
  if (llm) {
    handle('llm:configure', async (v) => (v && isUrl(v.url) ? pick(await llm.configure({ url: v.url })) : { error: 'invalid url' }));
    handle('llm:clear', async () => pick(await llm.clear()));
    handle('llm:status', () => { const i = llm.info(); return { ...pick(i), url: i.url ?? null }; });
  }
  // A key or its worker setting changed: workers that ran out of credit on the old one may try again (30 Nov).
  const clearBilling = (re) => { if (apiAuth) for (const w of workers) if (re.test(w.id) && apiAuth.get(w.id)?.status === 402) apiAuth.clear(w.id); };
  if (openaiKey) {
    handle('openaikey:configure', (key) => (typeof key === 'string' ? (clearBilling(/^codex$/), openaiKey.configure(key)) : { error: 'invalid key' }));
    handle('openaikey:workers', (on) => (typeof on === 'boolean' ? (clearBilling(/^codex$/), openaiKey.setWorkers(on)) : { error: 'invalid value' }));
    handle('openaikey:clear', () => { clearBilling(/^codex$/); return openaiKey.clear(); });
    handle('openaikey:status', () => openaiKey.status());
  }
  if (cortexKey) {
    // the key goes in once; only configured/last4 come back
    handle('cortexkey:configure', (key, o) => (typeof key === 'string' ? (clearBilling(/^claude-/), cortexKey.configure(key, { baseUrl: o && typeof o.baseUrl === 'string' ? o.baseUrl : '' })) : { error: 'invalid key' }));
    handle('cortexkey:workers', (on) => (typeof on === 'boolean' ? (clearBilling(/^claude-/), cortexKey.setWorkers(on)) : { error: 'invalid value' }));
    handle('cortexkey:clear', () => { clearBilling(/^claude-/); return cortexKey.clear(); });
    handle('cortexkey:status', () => cortexKey.status());
  }
  if (gemini) {
    // the key goes in once; only configured/used/cap come back
    handle('gemini:configure', (key) => (typeof key === 'string' ? gemini.configure(key) : { error: 'invalid key' }));
    handle('gemini:clear', () => gemini.clear());
    handle('gemini:status', () => gemini.status());
  }
  if (apiWorkerKeys && apiWorkerSettings) {
    const entryOf = (id) => (typeof id === 'string' ? apiWorker(id) : null);
    const entryStatus = (entry) => {
      const saved = (apiWorkerSettings.get() || {}).enabled || {};
      const enabled = typeof saved[entry.id] === 'boolean' ? saved[entry.id] : entry.enabledByDefault;
      const failed = !!(apiAuth && apiAuth.has(entry.id));
      return {
        id: entry.id, label: entry.label, ...apiWorkerKeys[entry.id].status(), enabled,
        readOnly: true, models: [...entry.models], defaultModel: entry.defaultModel,
        ...(failed ? { authFailed: true, reason: 'auth failed: replace key' } : {}),
        ...(entry.warning ? { warning: entry.warning } : {}),
      };
    };
    // Display fields only (Groq keeps its own Settings card); no key, URL secret or model list.
    handle('apiworker:catalog', () => API_WORKERS.filter((w) => w.id !== 'groq').map((w) => ({
      id: w.id, label: w.label, accent: w.accent, initials: w.initials, trains: w.trains, readOnly: w.readOnly, keyUrl: w.keyUrl, limits: w.limits,
    })));
    handle('apiworker:status', async (id) => {
      const entry = entryOf(id);
      if (!entry) return { error: 'unknown API worker' };
      return { ...entryStatus(entry), ...(entry.id === 'freellmapi' ? { port: await freeLlmApiPort() } : {}) };
    });
    handle('apiworker:configure', (id, key) => {
      const entry = entryOf(id);
      if (!entry) return { error: 'unknown API worker' };
      if (typeof key !== 'string') return { error: 'invalid key' };
      apiWorkerKeys[entry.id].set(key);
      if (apiAuth) apiAuth.clear(entry.id);
      if (typeof onApiWorkerConfigured === 'function') { try { void onApiWorkerConfigured(entry.id); } catch { /* probe is best effort */ } }
      return entryStatus(entry);
    });
    handle('apiworker:clear', (id) => { const entry = entryOf(id); if (!entry) return { error: 'unknown API worker' }; if (apiAuth) apiAuth.clear(entry.id); apiWorkerKeys[entry.id].clear(); return entryStatus(entry); });
    // One tiny chat against this provider only. The key never comes back, even inside the provider's message.
    const tryKey = async (entry, key) => {
      const k = typeof key === 'string' && key.trim() ? key.trim() : apiWorkerKeys[entry.id].get();
      if (!k) return { ok: false, error: 'No key' };
      try {
        const r = await apiChat({ id: entry.id, key: k, messages: [{ role: 'user', content: 'Reply with OK.' }], signal: AbortSignal.timeout(60000) });
        return { ok: true, model: (r && r.model) || entry.defaultModel };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e).split(k).join('[key]').slice(0, 300) };
      }
    };
    handle('apiworker:test', (id, key) => { const entry = entryOf(id); return entry ? tryKey(entry, key) : { error: 'unknown API worker' }; });
    handle('apiworker:add', async (key, id) => {
      if (typeof key !== 'string' || !key.trim() || key.length > 512) return { error: 'invalid key' };
      if (id !== undefined && id !== null && !entryOf(id)) return { error: 'unknown API worker' };
      // Recognition is by format only: no key is sent to a provider it was not made for.
      const ids = id ? [id] : recognizeKey(key);
      if (ids.length !== 1) return { pick: ids.length ? ids : [...API_WORKER_IDS] };
      const entry = entryOf(ids[0]);
      const t = await tryKey(entry, key);
      if (!t.ok) return { error: t.error, id: entry.id };
      apiWorkerKeys[entry.id].set(key.trim());
      if (apiAuth) apiAuth.clear(entry.id);
      if (typeof setApiWorkerEnabled === 'function') setApiWorkerEnabled(entry.id, true);
      if (typeof onApiWorkerConfigured === 'function') { try { void onApiWorkerConfigured(entry.id); } catch { /* probe is best effort */ } }
      return { added: entry.id, model: t.model };
    });
    handle('apiworker:enabled-set', (id, on) => {
      const entry = entryOf(id);
      if (!entry) return { error: 'unknown API worker' };
      if (typeof on !== 'boolean') return { error: 'invalid value' };
      if (typeof setApiWorkerEnabled !== 'function') return { error: 'worker toggles are not available' };
      setApiWorkerEnabled(entry.id, on);
      return entryStatus(entry);
    });
  }
  if (groqKeys && groqSummaryStore) {
    const status = () => {
      const saved = groqSummaryStore.get() || {};
      const failed = !!(apiAuth && apiAuth.has('groq'));
      return { ...groqKeys.status(), ...saved, enabled: saved.enabled !== false, usageProbe: saved.usageProbe !== false,
        ...(failed ? { authFailed: true, reason: 'auth failed: replace key' } : {}) };
    };
    handle('groq:status', () => status());
    handle('groq:configure', (key) => {
      if (typeof key !== 'string') return { error: 'invalid key' };
      const r = groqKeys.set(key);
      if (apiAuth) apiAuth.clear('groq');
      if (typeof onApiWorkerConfigured === 'function') { try { void onApiWorkerConfigured('groq'); } catch { /* probe is best effort */ } }
      return { ...r, ...status() };
    });
    handle('groq:clear', () => { if (apiAuth) apiAuth.clear('groq'); return groqKeys.clear(); });
    handle('groq:summary-set', (v) => {
      if (!v || typeof v !== 'object') return { error: 'invalid settings' };
      const prev = groqSummaryStore.get() || {};
      const next = { ...prev };
      if (typeof v.enabled === 'boolean') next.enabled = v.enabled;
      groqSummaryStore.set(next);
      return status();
    });
    handle('groq:usage-probe-set', (v) => {
      if (v !== undefined && typeof v !== 'boolean') return { error: 'invalid usage probe setting' };
      if (typeof v === 'boolean') {
        const next = { ...(groqSummaryStore.get() || {}), usageProbe: v };
        groqSummaryStore.set(next);
      }
      return status();
    });
  }
  if (runs) {
    handle('run:status', () => runs.status());
    // Thin UI control over the existing single-run tracker. No new run logic.
    handle('autopilot:start', (goal) => {
      if (runs.status()) return { error: 'autopilot already running' };
      if (typeof goal !== 'string' || !goal.trim() || goal.length > 500) return { error: 'goal must be 1-500 characters' };
      // A run that starts on a large context pays for it on every call: start Cortex fresh.
      if (typeof freshCortex === 'function') { try { freshCortex(); } catch { /* the run still starts */ } }
      const started = runs.start(goal.trim());
      if (autopilot) autopilot.started(goal.trim());
      return started;
    });
    handle('autopilot:stop', () => {
      const previous = runs.end();
      if (previous && autopilot) autopilot.stopped();
      return { stopped: !!previous, previous };
    });
  }
  if (typeof refreshUsage === 'function') {
    let lastRefresh = -Infinity;
    let refreshing = false;
    handle('usage:refresh', async () => {
      const at = clock();
      if (refreshing) return { ok: false, throttled: true, retryInMs: 0 };
      if (at - lastRefresh < 30000) return { ok: false, throttled: true, retryInMs: 30000 - (at - lastRefresh) };
      refreshing = true;
      lastRefresh = at;
      try { await refreshUsage(); return { ok: true }; } finally { refreshing = false; }
    });
  }
  if (cli) {
    handle('cli:status', () => cli.status());
    handle('cli:update', (id) => cli.update(id)); // id checked against a fixed allow-list inside
  }
  if (setup) {
    handle('setup:state', () => setup.state());
    handle('setup:complete', (v) => setup.complete(v && typeof v === 'object' ? v : {}));
  }
  if (updates) {
    handle('update:status', () => updates.state());
    handle('update:check', () => updates.check());
    handle('update:source-set', (folder) => updates.setSource(folder));
    handle('update:install', (options) => updates.install(options && typeof options === 'object' ? { closeIdle: options.closeIdle === true } : {}));
  }
  if (cortexEngine) {
    handle('plan:reply', (v) => {
      if (!v || typeof v !== 'object' || typeof v.step !== 'string' || (v.reply !== undefined && typeof v.reply !== 'string') || (v.mode !== undefined && !['decide', 'decide-all'].includes(v.mode))) return { error: 'invalid plan step' };
      const line = planStepLine({ step: v.step, reply: v.reply || '', mode: v.mode || '', userName: (profile && profile.info().userName) || 'The user' });
      if (!line) return { error: 'invalid plan step' };
      return cortexEngine.queueLine(line) ? { sent: true } : { error: 'Cortex wake is off: turn it on in Settings, Cortex, or type in the Cortex pane' };
    });
    handle('cortex:getEngine', () => cortexEngine.info());
    handle('cortex:setEngine', (e) => { if (!ENGINES.includes(e)) return { error: 'unknown engine' }; try { return cortexEngine.setEngine(e); } catch (err) { return { error: err.message }; } });
    handle('cortex:setAuto', (v) => (typeof v === 'boolean' ? cortexEngine.setAuto(v) : { error: 'invalid value' }));
    handle('cortex:setCompact', (v) => (typeof v === 'boolean' ? cortexEngine.setCompact(v) : { error: 'invalid value' }));
    handle('cortex:setWake', (v) => (typeof v === 'boolean' ? cortexEngine.setWake(v) : { error: 'invalid value' }));
    handle('cortex:dismiss', () => cortexEngine.dismiss());
    handle('cortex:resend-handshake', () => cortexEngine.resendHandshake());
    handle('cortex:interrupt-wake', () => cortexEngine.interruptWake());
    handle('cortex:resend-wake', () => cortexEngine.resendWake());
  }
  if (profile) {
    handle('profile:get', () => profile.info());
    handle('profile:set-user-name', (name) => profile.setUserName(name));
  }
  if (debugTrace) {
    handle('debug:get', () => debugTrace.info());
    handle('debug:set', (on) => (typeof on === 'boolean' && typeof saveDebug === 'function' ? saveDebug(on) : { error: 'invalid value' }));
    handle('debug:open', () => (typeof openDebugLogs === 'function' ? openDebugLogs() : null));
    handle('debug:openFile', () => (typeof openDebugFile === 'function' ? openDebugFile() : null));
    handle('debug:openExitLog', () => (typeof openExitLog === 'function' ? openExitLog() : null));
    handle('debug:bundle', () => (typeof saveDebugBundle === 'function' ? saveDebugBundle() : { error: 'not available' }));
    handle('debug:storage', () => (debugBundle ? debugBundle.storage() : { error: 'not available' }));
    handle('debug:clear-logs', () => (debugBundle ? debugBundle.clearOldLogs() : { error: 'not available' }));
  }
  handle('plan:read', () => readPlan()); // main reads only <project>/.cortex/plan.md
  handle('summary:read', () => readSummary()); // <project>/.cortex/summary.md, written by Cortex
  // Newest screenshots under Docs/evidence and .cortex/captures as thumbnails; open checks the path stays inside them.
  handle('evidence:list', (n) => listEvidence(Number.isFinite(n) ? n : 8));
  handle('evidence:open', (rel) => openEvidence(rel));
  handle('evidence:runs', () => listEvidenceRuns());
  handle('cortexdoc:read', (name) => (typeof name === 'string' ? readCortexDoc(name) : null));
  handle('cards:list', () => listCards());
  if (neuralVoice) {
    handle('neural:status', () => neuralVoice.status());
    handle('neural:install', () => neuralVoice.install());
    handle('neural:speak', (text, voice) => (typeof text === 'string' ? neuralVoice.speak(text.slice(0, 1200), typeof voice === 'string' ? voice : undefined) : { error: 'no text' }));
  }
  if (cortexChat) {
    // Claude-Code-style view of the Cortex pane, read from Claude's own transcript; typed text goes through the wake queue.
    handle('chat:read', (opts) => { try { const o = opts && typeof opts === 'object' ? opts : {}; return cortexChat.read(Number.isInteger(o.limit) ? { limit: Math.max(1, Math.min(4000, o.limit)), since: typeof o.since === 'string' ? o.since : null } : {}); } catch (e) { return { messages: [], error: e.message }; } });
    handle('chat:send', (text) => {
      if (typeof text !== 'string' || !text.trim() || text.length > 8000) return { error: 'empty or too long' };
      if (!cortexEngine) return { error: 'Cortex is not running' };
      // Typed as the user's own message (3.1.2): no [cortex] prefix, and wake does not need to be on.
      // 3.1.6 chat v2: the id lets the chat follow the message queued -> typed -> delivered.
      const r = cortexEngine.queueLine(text.trim(), { user: true });
      return r ? { sent: true, ...(r && r.id ? { id: r.id } : {}) } : { error: 'Cortex could not take the message' };
    });
    handle('chat:cancel', (id) => (cortexEngine && typeof id === 'string' ? cortexEngine.cancelLine(id) : { error: 'no such queued message' }));
    // 3.1.6 chat v2: earlier Cortex sessions (read-only) and a fresh session from the chat header.
    handle('chat:sessions', () => { try { return cortexChat.listSessions(); } catch { return []; } });
    handle('chat:read-session', (file) => cortexChat.readSession(file));
    handle('chat:fresh', () => (cortexEngine ? cortexEngine.freshSession() : { error: 'Cortex is not running' }));
    // The chat's @ picker: project files from git (tracked plus untracked, ignored never), cached 30 s per project.
    let fileCache = { root: null, at: 0, files: [] };
    handle('chat:files', async (query) => {
      const root = getProjectPath ? getProjectPath() : null;
      if (!root || typeof query !== 'string') return [];
      if (fileCache.root !== root || clock() - fileCache.at > 30000) {
        let out = '';
        try { out = String(await gitLsFiles(root)); } catch { out = ''; }
        // Paths git gives are relative; anything absolute or with .. is dropped all the same.
        const files = out.split('\n').map((l) => l.trim()).filter((f) => f && !f.startsWith('/') && !/^[a-z]:/i.test(f) && !f.split('/').includes('..')).slice(0, 50000);
        fileCache = { root, at: clock(), files };
      }
      return rankFiles(fileCache.files, query.slice(0, 200));
    });
    // Links in the chat open only on a click: http(s) in the system browser, files only inside the project.
    const sh = () => shell || require('electron').shell;
    handle('chat:open-url', async (raw) => {
      let u; try { u = new URL(String(raw)); } catch { return { error: 'not a link' }; }
      if (typeof raw !== 'string' || (u.protocol !== 'https:' && u.protocol !== 'http:')) return { error: 'only http and https links open' };
      await sh().openExternal(u.href);
      return { ok: true };
    });
    handle('chat:open-path', async (p) => {
      const root = getProjectPath ? getProjectPath() : null;
      if (!root) return { error: 'no project is open' };
      if (typeof p !== 'string' || !p.trim() || p.includes('\0') || p.length > 1000) return { error: 'not a path' };
      const fs = require('node:fs'); const path = require('node:path');
      // The real path (symlinks and junctions followed) must sit inside the project's real path.
      let real; let top;
      try { real = fs.realpathSync(path.isAbsolute(p) ? p : path.join(root, p)); top = fs.realpathSync(root); } catch { return { error: 'not found' }; }
      const rel = path.relative(process.platform === 'win32' ? top.toLowerCase() : top, process.platform === 'win32' ? real.toLowerCase() : real);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { error: 'outside the project' };
      const err = await sh().openPath(real);
      return err ? { error: err } : { ok: true };
    });
    // The chat's "/" picker: installed skills (personal, plugin and project), names and descriptions only.
    handle('chat:skills', () => { try { return require('./skills').listSkills({ projectPath: getProjectPath ? getProjectPath() : null, source: true }); } catch { return []; } });
    // A pasted picture is saved into the project so Cortex can read it by path; the chat sends the path.
    handle('chat:paste-image', (b64, mime) => {
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mime];
      if (!ext || typeof b64 !== 'string' || !b64 || b64.length > 14_000_000) return { error: 'paste a PNG, JPEG, WebP or GIF under 10 MB' };
      const root = getProjectPath ? getProjectPath() : null;
      if (!root) return { error: 'no project is open' };
      try {
        const fs = require('node:fs'); const path = require('node:path');
        const dir = path.join(root, '.cortex', 'captures');
        fs.mkdirSync(dir, { recursive: true });
        const name = `paste-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
        fs.writeFileSync(path.join(dir, name), Buffer.from(b64, 'base64'));
        return { path: `.cortex/captures/${name}` };
      } catch (e) { return { error: e.message }; }
    });
  }
  if (netsys) {
    handle('netsys:get', () => ({ state: netsys.state(), hosts: netsys.hosts() }));
    handle('netsys:set-hosts', (list) => { try { const hosts = netsys.setHosts(list); void netsys.tick(); return { hosts }; } catch (e) { return { error: e.message }; } });
  }
  handle('orb:get', () => ({ enabled: orb ? orb.enabled() : false }));
  handle('orb:set', (on) => ({ enabled: orb ? orb.setEnabled(on === true) : false }));
  if (voice) {
    handle('voice:get', () => voice.info());
    handle('voice:clip', (cat) => (typeof cat === 'string' ? voice.clip(cat) : null));
    // A CESP sound pack folder the user picked (peon-ping / OpenPeon format); null clears it.
    handle('voice:pack', async (clear) => {
      if (clear === true) return voice.setPack('');
      const r = await showOpenDialog({ title: 'Choose a sound pack folder (with openpeon.json)', properties: ['openDirectory'] });
      if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return voice.info();
      return voice.setPack(r.filePaths[0]);
    });
    handle('voice:set', (v) => { try { return voice.set(v && typeof v === 'object' ? v : {}); } catch (e) { return { error: e.message }; } });
    // Push-to-talk: audio in, text out, then the text goes to Cortex as the user's words.
    handle('voice:transcribe', async (audio, mime) => {
      if (!(audio instanceof ArrayBuffer || ArrayBuffer.isView(audio))) return { error: 'invalid audio' };
      const r = await voice.transcribe(Buffer.from(audio instanceof ArrayBuffer ? audio : audio.buffer), typeof mime === 'string' ? mime.slice(0, 60) : 'audio/webm');
      if (r.error) return r;
      const who = (profile && profile.info().userName) || 'The user';
      const sent = cortexEngine ? cortexEngine.queueLine(`[voice] ${who} said: "${r.text.replace(/\s+/g, ' ').slice(0, 2000)}"`) : false;
      return { text: r.text, sent: !!sent, ...(sent ? {} : { error: 'Cortex wake is off: turn it on in Settings, Cortex' }) };
    });
  }
  if (assistant) {
    // Side chat: a spoken, read-only answer about live state. The Cortex CLI and jobs never see it.
    handle('assistant:ask', async (q) => {
      let text = typeof q === 'string' ? q : '';
      const audio = q && typeof q === 'object' ? q.audio : null;
      if (audio instanceof ArrayBuffer || ArrayBuffer.isView(audio)) {
        if (!voice) return { error: 'voice is unavailable' };
        const buf = audio instanceof ArrayBuffer
          ? Buffer.from(audio)
          : Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
        const r = await voice.transcribe(buf, typeof q.mime === 'string' ? q.mime.slice(0, 60) : 'audio/webm');
        if (r.error) return { error: r.error };
        text = r.text || '';
      }
      text = String(text).replace(/\s+/g, ' ').trim().slice(0, 1000);
      if (!text) return { error: 'nothing to ask' };
      try { return { question: text, reply: await assistant.answer('desktop', text) }; } catch (e) { return { question: text, error: e.message }; }
    });
  }
  // The renderer's clipboard needs a permission the app refuses; main writes plain text instead.
  // Terminal copy and paste go through main too (Ctrl+V in the Cortex CLI did nothing, 28 Nov). Plain text only, capped.
  // Electron 45's clipboard is async: without await, String(promise) pasted "[object Promise]" (29 Nov).
  const clip = () => clipboard || require('electron').clipboard;
  handle('clipboard:read', async () => { try { return String((await clip().readText()) || '').slice(0, 200000); } catch { return ''; } });
  handle('clipboard:write', async (text) => { if (typeof text !== 'string' || text.length > 200000) return false; try { await clip().writeText(text); return true; } catch { return false; } });
  handle('voice:state', (s) => { setVoiceState(typeof s === 'string' ? s : null); return true; });
  const projectRoot = () => (typeof getProjectPath === 'function' ? getProjectPath() : (session && session.allowedCwd ? session.allowedCwd() : null));
  // 3.1.6: Settings approves the allow-list. The first read records a baseline, so an upgrade shows no false warning.
  const approvedCommands = allowedApproved ? createApprovedCommands(allowedApproved) : null;
  handle('allowed:get', () => {
    const root = projectRoot();
    if (!root) return { error: 'no project loaded' };
    const approved = approvedCommands ? approvedCommands.get(root) : undefined;
    const status = allowedCommandsStatus(root, { approved });
    if (approvedCommands && approved === undefined) approvedCommands.set(root, status.commands);
    return status;
  });
  handle('allowed:save', (list) => {
    const root = projectRoot();
    if (!root) return { error: 'no project loaded' };
    if (!Array.isArray(list) || list.length > 200) return { error: 'expected up to 200 command strings' };
    const saved = writeAllowedCommands(root, list);
    if (approvedCommands) approvedCommands.set(root, saved.commands);
    return saved;
  });
  handle('delegates:list', () => (delegateJournal ? delegateJournal.list() : []));
  if (editorControl) {
    handle('editor:status', async () => ({ unreal: await editorControl.status('unreal'), blender: await editorControl.status('blender') }));
    handle('editor:config-get', () => editorControl.config());
    handle('editor:config-set', (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid settings' };
      const patch = {};
      for (const k of ['editorAuto', 'closeWhenIdle']) if (v[k] !== undefined) { if (typeof v[k] !== 'boolean') return { error: `${k} must be true or false` }; patch[k] = v[k]; }
      for (const k of ['unrealPath', 'blenderPath']) if (v[k] !== undefined) {
        if (typeof v[k] !== 'string' || v[k].length > 400 || (v[k] && !/\.exe$/i.test(v[k]))) return { error: `${k} must be the path of an .exe` };
        patch[k] = v[k].trim();
      }
      return editorControl.setConfig(patch);
    });
  }
  if (decisions) {
    const did = (id) => typeof id === 'string' && /^D-\d{1,6}$/.test(id);
    handle('decisions:list', () => decisions.list());
    handle('decisions:answer', (id, v) => {
      if (!did(id) || !v || typeof v !== 'object' || typeof v.optionId !== 'string') return { error: 'invalid answer' };
      if (v.note !== undefined && (typeof v.note !== 'string' || v.note.length > 600)) return { error: 'note must be at most 600 characters' };
      try { return decisions.answer(id, { optionId: v.optionId, note: v.note || '', always: v.always === true }); } catch (e) { return { error: e.message }; }
    });
    handle('decisions:rules', () => { try { return decisions.rules(); } catch { return []; } });
    handle('decisions:rule-remove', (tag) => {
      if (typeof tag !== 'string' || tag.length > 40) return { error: 'invalid rule' };
      try { return decisions.removeRule(tag); } catch (e) { return { error: e.message }; }
    });
  }
  if (tasks) {
    const state = () => ({ summary: tasks.summary(), tasks: tasks.list({ includeArchived: true }), recent: tasks.recent(12) });
    handle('tasks:list', () => state());
    handle('tasks:get', (id) => (taskId(id) ? tasks.get(id) : null));
    handle('tasks:create', (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid task' };
      const title = taskText(v.title, 200);
      if (!title) return { error: 'title must be 1 to 200 characters' };
      if (v.description !== undefined && (typeof v.description !== 'string' || v.description.length > 4000)) return { error: 'description must be at most 4000 characters' };
      if (v.planStep !== undefined && (typeof v.planStep !== 'string' || v.planStep.length > 200)) return { error: 'plan step must be at most 200 characters' };
      if (v.acceptanceCriteria !== undefined && !taskList(v.acceptanceCriteria, 20, 500)) return { error: 'acceptance criteria must be up to 20 short strings' };
      if (v.dependencyIds !== undefined && !taskList(v.dependencyIds, 20, 40)) return { error: 'dependencies must be up to 20 task ids' };
      return tasks.create({
        title,
        ...(typeof v.description === 'string' ? { description: v.description } : {}),
        ...(typeof v.planStep === 'string' ? { planStep: v.planStep } : {}),
        ...(Array.isArray(v.acceptanceCriteria) ? { acceptanceCriteria: v.acceptanceCriteria } : {}),
        ...(Array.isArray(v.dependencyIds) ? { dependencyIds: v.dependencyIds } : {}),
      });
    });
    handle('tasks:update', (id, v) => {
      if (!taskId(id) || !v || typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid task update' };
      const keys = Object.keys(v);
      if (!keys.length || keys.some((key) => !TASK_PATCH_KEYS.has(key))) return { error: 'unsupported task field' };
      if (v.title !== undefined && !taskText(v.title, 200)) return { error: 'title must be 1 to 200 characters' };
      if (v.description !== undefined && (typeof v.description !== 'string' || v.description.length > 4000)) return { error: 'description must be at most 4000 characters' };
      if (v.planStep !== undefined && (typeof v.planStep !== 'string' || v.planStep.length > 200)) return { error: 'plan step must be at most 200 characters' };
      if (v.acceptanceCriteria !== undefined && !taskList(v.acceptanceCriteria, 20, 500)) return { error: 'acceptance criteria must be up to 20 short strings' };
      if (v.dependencyIds !== undefined && !taskList(v.dependencyIds, 20, 40)) return { error: 'dependencies must be up to 20 task ids' };
      return tasks.update(id, v);
    });
    const reviewText = (v, field, required) => {
      if (v === undefined && !required) return '';
      if (typeof v !== 'string' || v.length > 1200 || (required && !v.trim())) return null;
      return v.trim();
    };
    // Reviews carry the profile name; the task store falls back to "the user".
    const reviewer = () => { try { const n = profile && profile.info().userName; return n ? { reviewer: n } : {}; } catch { return {}; } };
    handle('tasks:accept', (id, v) => {
      if (!taskId(id) || (v !== undefined && (!v || typeof v !== 'object' || Array.isArray(v)))) return { error: 'invalid acceptance' };
      const note = reviewText(v && v.note, 'note', false);
      const limitations = reviewText(v && v.limitations, 'limitations', false);
      if (note === null || limitations === null) return { error: 'review notes must be at most 1200 characters' };
      return tasks.accept(id, { ...(note ? { note } : {}), ...(limitations ? { limitations } : {}), ...reviewer() });
    });
    handle('tasks:request-changes', (id, v) => {
      if (!taskId(id) || !v || typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid change request' };
      const reason = reviewText(v.reason, 'reason', true);
      if (!reason) return { error: 'a change reason is required' };
      return tasks.requestChanges(id, { reason, ...reviewer() });
    });
    handle('tasks:mark-blocked', (id, v) => {
      if (!taskId(id) || !v || typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid blocker' };
      const reason = reviewText(v.reason, 'reason', true);
      if (!reason) return { error: 'a blocker reason is required' };
      return tasks.markBlocked(id, { reason, ...reviewer() });
    });
    handle('tasks:reopen', (id, v) => {
      if (!taskId(id) || (v !== undefined && (!v || typeof v !== 'object' || Array.isArray(v)))) return { error: 'invalid reopen' };
      const reason = reviewText(v && v.reason, 'reason', false);
      if (reason === null) return { error: 'reopen reason must be at most 1200 characters' };
      return tasks.reopen(id, { ...(reason ? { reason } : {}) });
    });
    handle('tasks:archive', (id) => (taskId(id) ? tasks.archive(id) : { error: 'invalid task id' }));
    handle('tasks:attach-job', (id, jobId) => {
      if (!taskId(id) || typeof jobId !== 'string' || !/^[0-9a-f]{4,64}$/.test(jobId)) return { error: 'invalid task or job id' };
      const job = runner && runner.get ? runner.get(jobId) : null;
      if (!job) return { error: 'unknown job' };
      if (job.taskId && job.taskId !== id) return { error: 'job is already linked to another task' };
      try {
        const view = tasks.linkJob(id, jobId, 'attach');
        if (runner.setTask) runner.setTask(jobId, id);
        return view;
      } catch (e) { return { error: e && e.message ? e.message : 'could not attach job' }; }
    });
  }
  if (runner) {
    // output stays in main: events and the list carry lastLine only; jobs:output serves the tail on demand
    const lite = ({ output, ...rest }) => rest; // eslint-disable-line no-unused-vars
    const isJobId = (v) => typeof v === 'string' && /^[0-9a-f]{4,64}$/.test(v);
    handle('jobs:list', () => jobsForProject(runner.list(), session && session.allowedCwd ? session.allowedCwd() : null).map(lite));
    handle('jobs:output', (id) => {
      const j = isJobId(id) ? runner.get(id) : null;
      if (!j) return null;
      if (runner.markRead) runner.markRead(id);
      return j.output.slice(-OUTPUT_TAIL);
    });
    handle('jobs:cancel', (id) => { if (isJobId(id)) runner.cancel(id); });
    // Review drawer: one changed file's diff. Only files the job recorded, inside the loaded project (29 Nov).
    handle('jobs:diff', async (id, file) => {
      const j = isJobId(id) ? runner.get(id) : null;
      const cwd = session && session.allowedCwd ? session.allowedCwd() : null;
      if (!j || !cwd || !isStr(file) || !Array.isArray(j.changedFiles) || !j.changedFiles.includes(file)) return { error: 'not a changed file of this job' };
      if (/^([a-z]:|[\\/])/i.test(file) || file.split(/[\\/]/).includes('..')) return { error: 'not a project file' };
      const diff = await (fileDiff || require('./jobs').defaultFileDiff)(cwd, file);
      return { file, diff };
    });
    // direct start from the UI: same runner as Cortex, but no MCP round trip
    handle('jobs:start', (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid job' };
      const { worker, task, mode, model } = v;
      if (!isStr(worker)) return { error: 'invalid worker' };
      if (!workers.some((w) => w.id === worker && w.enabled)) return { error: 'unknown worker' };
      if (typeof task !== 'string' || !task.trim() || task.length > 20000) return { error: 'task must be 1-20000 characters' };
      if (mode !== 'read' && mode !== 'edit') return { error: 'mode must be read or edit' };
      if (worker === 'antigravity' && mode === 'edit') return { error: 'antigravity is read-only' };
      if (model !== undefined && model !== null && typeof model !== 'string') return { error: 'invalid model' };
      const api = apiWorker(worker);
      if (apiAuth && apiAuth.has(worker)) return { error: `${worker}: ${apiAuth.reason(worker) || 'auth failed: replace key'}` };
      if (model && !['freebuff', 'copilot', 'antigravity'].includes(worker) && !api) return { error: 'model is only supported for freebuff, copilot, antigravity or an API worker' };
      if (worker === 'antigravity' && model && !ANTIGRAVITY_MODELS.includes(model)) return { error: 'unknown antigravity model' };
      if (model && worker === 'freebuff' && freebuffModels.length && !freebuffModels.includes(model)) return { error: 'unknown Freebuff model' };
      if (worker === 'copilot' && model && !COPILOT_MODELS.includes(model)) return { error: 'unknown copilot model' };
      if (api && model && !api.models.includes(model)) return { error: `unknown ${api.label} model` };
      const job = runner.start({ worker, task: task.trim(), mode, ...(model ? { model } : {}) });
      return { jobId: job.id, state: job.state, ...(job.model ? { model: job.model } : {}) };
    });
    runner.onUpdate((job) => send('jobs:update', lite(job)));
  }
  handle('pty:write', (paneId, text) => {
    if (isStr(paneId) && typeof text === 'string' && text.length <= 65536) ptyManager.write(paneId, text);
  });
  handle('pty:resize', (paneId, cols, rows) => {
    if (isStr(paneId) && isDim(cols, 1000) && isDim(rows, 1000)) ptyManager.resize(paneId, cols, rows);
  });
  handle('pty:read', (paneId, since) => {
    if (!isStr(paneId)) return null;
    return ptyManager.read(paneId, Number.isInteger(since) && since >= 0 ? since : 0);
  });

  // batch: one send per pane per flush window
  ptyManager.onData((paneId, chunk) => {
    if (pending.has(paneId)) { pending.set(paneId, pending.get(paneId) + chunk); return; }
    pending.set(paneId, chunk);
    schedule(() => {
      const data = pending.get(paneId);
      pending.delete(paneId);
      if (data && ptyManager.state?.(paneId) !== 'none') send('pty:data', { paneId, data });
    });
  });
  ptyManager.onState((paneId, state, detail) => send('pty:state', { paneId, state, detail }));
}

module.exports = { jobsForProject, planStepLine, registerIpc };
