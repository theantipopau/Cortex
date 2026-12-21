'use strict';
const path = require('node:path');
const os = require('node:os');
require('./shell-path').fixPath(); // macOS and Linux: before anything looks for a CLI
const { app, BrowserWindow, Notification, Tray, Menu, globalShortcut, ipcMain, dialog, safeStorage, nativeImage, desktopCapturer, shell, screen, session: electronSession, protocol, net } = require('electron');
// Full-size evidence images, GIFs and videos for the Summary tab; the handler serves only files inside
// the project's evidence folders (registered before ready so <video> can stream with range requests).
protocol.registerSchemesAsPrivileged([{ scheme: 'cortex-evidence', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
const { loadWorkers, advisorSpec, cortexPrompt, ENGINES, ENGINE_MODEL } = require('./workers');
const { createCortexEngine } = require('./cortex-engine');
const { createUserProfile } = require('./profile');
const { quotaFromSnapshots } = require('./quota');
const { createJobRunner } = require('./jobs');
const { createAttentionStore, registerAttentionIpc } = require('./attention-store');
const { createJobNotifier } = require('./job-notify');
const { createJobJournal } = require('./job-journal');
const { createDelegateJournal } = require('./delegate-journal');
const { createTaskStore } = require('./task-store');
const { createPlanTicker } = require('./plan-tick');
const { createDecisionStore, answerLine } = require('./decisions');
const { createPausedCards } = require('./paused-card');
const { haDecisionPush, clearPush } = require('./decision-push');
const { createLimitCard } = require('./limit-card');
const { createCommandAdapter } = require('./command-runner');
const { createAdapters, probeWorkers, FREEBUFF_MODELS } = require('./job-adapters');
const { startCortexMcp } = require('./cortex-mcp');
const { isAssetLoadFailure } = require('./load-guard');
const { createCapture } = require('./capture');
const { createGeminiImage } = require('./gemini-image');
const { createRunTracker } = require('./run-tracker');
const { createAutopilot } = require('./autopilot');
const { refreshCortexContext, createCortexMeter } = require('./cortex-context');
const { restoreEditorWindow } = require('./editor-window');
const { createEvidence } = require('./evidence');
const { createOrbWindow } = require('./orb-window');
const { createNetSys } = require('./netsys');
const { createCortexChat } = require('./cortex-chat');
const { createNeuralVoice } = require('./neural-voice');
const { createVoice } = require('./voice');
const { createEditorControl, createEditorIdleCloser, createUnrealSaver, lastEditorJobClean, staleEditorChange, LABEL: EDITOR_LABEL } = require('./editor-control');
// .ico is Windows-only; the other systems take a PNG (the tray shrinks it to its own size).
const APP_ICON = path.join(__dirname, 'assets', process.platform === 'win32' ? 'cortex.ico' : 'cortex-512.png');
const { createProjectStore } = require('./projects');
const { createPtyManager, nodePtySpawn } = require('./pty-manager');
const { attachPaneScreen } = require('./cortex-screen');
const { createSession, resolveCommand, paneEnv } = require('./session');
const { registerIpc } = require('./ipc');
const { createCliUpdates } = require('./cli-updates');
const { migrateProfile, verifyMigratedSecrets } = require('./migrate');
const { createSetup } = require('./setup');
const { createAppUpdate } = require('./app-update');
const { createPaneUsage } = require('./pane-usage');
const { createCopilotCredits } = require('./copilot-credits');
const CLI_WORKER = { agy: 'antigravity' }; // usage-probe CLI -> worker id
const { createUsageProbe } = require('./usage-probe');
const { createFreebuffUsage } = require('./freebuff-usage');
const { FREEBUFF_MODEL_IDS } = require('./freebuff-settings');
const { prepareFreebuffEngine } = require('./freebuff-engine');
const { createCortexTrace } = require('./cortex-trace');
const { createExitDiagnostics } = require('./exit-diagnostics');
const { scanOrphans } = require('./orphan-processes');
const { createApiUsageProbe } = require('./api-usage-probe');
const { createGroqSummarizer, createGroqUsageProbe, groqChat } = require('./groq');
const { createPhoneAssistant } = require('./phone-assistant');
const { createNetHealth } = require('./net-health');
const { createPhoneServer } = require('./phone-server');
const { createPhonePush } = require('./phone-push');
const { createPhoneAlerts } = require('./phone-alerts');
const { createWyomingServer } = require('./wyoming-server');
const { createHaTools } = require('./ha-tools-mcp');
const { createHaAllow } = require('./ha-allow');
const { API_WORKERS, apiWorker, apiChat, createApiKeyStore, withApiWorkers } = require('./api-workers');
const { probeApiKey } = require('./api-key-probe');
const { createAuthFailureStore, isAuthError, isBillingError, authStatusOf, BILLING_REASON } = require('./api-auth');
const { startSnapshots, createSnapshotCache } = require('./snapshots');
const { resetConnectorCache, probeTcp, probeProcess } = require('./connectors');
const { readCodexUsage } = require('./collectors/codex-usage');
const { createTelemetryCollector } = require('./telemetry');
const { createHomeAssistant, createSafeStorageStore, fileStore } = require('./home-assistant');
const { createCortexKey } = require('./cortex-key');
const { createDebugBundle } = require('./debug-bundle');
const { createHaActions } = require('./ha-actions');
const { createHaRemote, createHaUsage, createHaJobEvents } = require('./ha-remote');
const { createLocalLlm, createJsonStore, localChat } = require('./local-llm');
const { toggleWindow, registerHotkey, registerWindowIpc, watchWindow } = require('./window');
const { configureDebugPort } = require('./debug-port');
const { createWallController, createWallConfigStore } = require('./wall-window');
const { createWallStateBridge, projectWorker } = require('./wall-state');
const { connectorCapabilities } = require('./connectors');
const { createInstaller } = require('./inventory-install');
const { workerPowers, findUnrealMcp } = require('./powers');
const { claudeLogs } = require('./collectors/claude-logs');
const { claudeUsage } = require('./collectors/claude-usage');
const { antigravity } = require('./collectors/antigravity');
const { freebuff } = require('./collectors/freebuff');
const { codexUsage } = require('./collectors/codex-usage');
const { inventory } = require('./collectors/inventory');

const HOTKEY = 'Control+Alt+Space';
const freebuffModelName = (id) => Object.keys(FREEBUFF_MODEL_IDS).find((name) => FREEBUFF_MODEL_IDS[name] === id) ?? id;
const DEV = process.argv.includes('--dev');
const DEV_URL = process.env.OVERLAY_DEV_URL || 'http://localhost:5173/workspace.html';
const WALL_DEV_URL = DEV ? new URL('wall.html', DEV_URL).href : '';
configureDebugPort(app, process.env);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Copying must beat Chromium's first read of Local State, so it runs before
  // the app is ready; safeStorage verification happens in start().
  const startupMigration = migrateProfile({
    userData: app.getPath('userData'),
    source: path.join(app.getPath('appData'), 'Electron'),
    isPackaged: app.isPackaged,
  });
  app.whenReady().then(() => start(startupMigration));
}

let tray = null; // module-level so it is not garbage-collected

async function start(migration = null) {
  let win = null;
  let wall = null;
  let wallBridge = null;
  let quitting = false;
  let stopped = false;
  let loadErrorShown = false;
  let cortexTrace = null;
  const dataDir = app.getPath('userData');
  verifyMigratedSecrets({
    userData: dataDir,
    verifySecrets: (dir) => {
      const out = [];
      for (const file of ['home-assistant.json', 'gemini.json']) {
        try {
          const saved = JSON.parse(require('node:fs').readFileSync(path.join(dir, file), 'utf8'));
          if (!saved || !saved.enc) continue;
          out.push({ file, ok: safeStorage.isEncryptionAvailable() && !!safeStorage.decryptString(Buffer.from(saved.enc, 'base64')) });
        } catch { out.push({ file, ok: false }); }
      }
      return out;
    },
  });
  const usageSnapshotsFile = path.join(dataDir, 'usage-snapshots.json');
  const cache = createSnapshotCache({ file: usageSnapshotsFile });
  const apiWorkerSettings = fileStore({ file: path.join(dataDir, 'api-workers.json') });
  // The gemini worker borrows the Gemini image key until it has its own; clearing the image key ends that.
  const geminiImageKey = createSafeStorageStore({ file: path.join(dataDir, 'gemini.json'), safeStorage });
  const apiWorkerKeys = Object.fromEntries(API_WORKERS.map((entry) => [entry.id,
    createApiKeyStore({ entry, file: path.join(dataDir, entry.keyFile), safeStorage,
      ...(entry.id === 'gemini' ? { fallback: () => (geminiImageKey.get() || {}).token || null } : {}) })]));
  const groqKeys = apiWorkerKeys.groq;
  const apiAuth = createAuthFailureStore();
  const groqSummaryStore = fileStore({ file: path.join(dataDir, 'groq-summary.json') });
  const groqSummary = createGroqSummarizer({ getKey: () => groqKeys.get(), getSettings: () => groqSummaryStore.get() || {},
    // The local model (llama-server) shortens job reports first when it is up; it was never picked as a worker (15 Nov).
    local: { available: () => !!(llm.status() === 'connected'), chat: async (messages, { signal }) => (await localChat({ base: llm.info().url || 'http://127.0.0.1:8080', messages, maxTokens: 400, signal })).text } });
  const debugStore = fileStore({ file: path.join(dataDir, 'cortex-debug.json') });
  const debugPref = debugStore.get();
  cortexTrace = createCortexTrace({
    dir: path.join(dataDir, 'cortex-logs'),
    enabled: !debugPref || debugPref.transcript !== false,
    outputSampleMs: 60000, outputTailChars: 2000, // events stay complete; pane text is sampled once a minute
    meta: { appVersion: app.getVersion(), platform: process.platform, electron: process.versions.electron },
  });
  const exitDiagnostics = createExitDiagnostics({
    dir: path.join(dataDir, 'cortex-logs'), trace: cortexTrace, app,
  });
  const lastExit = exitDiagnostics.previousExit();
  exitDiagnostics.install();
  try {
    const orphans = scanOrphans();
    if (orphans.length) {
      console.warn(`orphaned worker processes: ${orphans.map((p) => `${p.name}:${p.pid}`).join(', ')}`);
      cortexTrace?.event('orphans', { processes: orphans });
    }
  } catch { /* process inspection is diagnostic only */ }
  // Migrate the old Freebuff-only file into the general usage snapshot cache.
  const freebuffUsageFile = path.join(app.getPath('userData'), 'freebuff-last-usage.json');
  try {
    const s = JSON.parse(require('node:fs').readFileSync(freebuffUsageFile, 'utf8'));
    if (s && s.source === 'freebuff-usage' && !cache.list().some((x) => x.source === s.source)) cache.set(s);
  } catch { /* no legacy reading */ }
  // The engine republishes about once a second while a wake waits, only to move
  // the timers on screen; the trace keeps state changes (12 Nov: 269 of 388 lines were timer-only).
  let tracedEngine = '';
  let tracedEngineAt = 0;
  const send = (channel, payload) => {
    if (channel === 'cortex:notify') cortexTrace?.event(channel, payload);
    if (channel === 'cortex:engine') {
      // 15 Nov: token counts and meters changed on every wake (207 lines, 162 KB in 55 min). The trace keeps
      // real state changes plus one full snapshot every 5 minutes; job-id lists are logged as their sizes.
      const p = payload || {};
      const key = JSON.stringify([p.engine, p.auto, p.wake, p.resting, p.startup, p.startupUnconfirmed, p.wakeState, p.wakeStalled, p.wakeBlocked, p.wakeNeedsInterrupt, p.cortexDown, p.compact, p.suggest, p.jobs, p.lastSwitch]);
      if (key !== tracedEngine || Date.now() - tracedEngineAt >= 300000) {
        tracedEngine = key; tracedEngineAt = Date.now();
        cortexTrace?.event(channel, Object.fromEntries(Object.entries(p).map(([k, v]) => (Array.isArray(v) && /JobIds$/.test(k) ? [k, v.length] : [k, v]))));
      }
    }
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    wallBridge?.note(channel);
  };

  let haUsage = null;
  let cortexEngine = null;
  let phonePush = null; let phoneAlerts = null; // made with the phone server below; used by earlier stores
  let cortexScreen = null;
  const cachingSend = (channel, payload) => {
    if (channel === 'snapshot') {
      // Rejected updates are stale or a startup no-data event; do not let them
      // blank a last-known reading that the cache is deliberately keeping.
      if (!cache.set(payload)) return;
      payload = cache.get(payload.source) || payload; // merged or kept reading, as stored
      if (haUsage) haUsage.feed(payload); if (cortexEngine) cortexEngine.onSnapshot(payload);
    }
    send(channel, payload);
  };

  const workersFile = process.env.OVERLAY_WORKERS_FILE || path.join(__dirname, 'workers.default.json');
  const loaded = loadWorkers(workersFile);
  const { errors } = loaded;
  const workers = withApiWorkers(loaded.workers);
  if (errors.length) console.warn('workers:', errors.join('; '));
  // API workers are optional: their registry default applies until Settings stores a choice.
  const savedApiWorkers = (apiWorkerSettings.get() || {}).enabled || {};
  for (const w of workers) {
    const entry = apiWorker(w.id);
    if (entry) w.enabled = typeof savedApiWorkers[entry.id] === 'boolean' ? savedApiWorkers[entry.id] : entry.enabledByDefault;
  }
  let workerView = workers.map((w) => {
    let powers = [];
    try { powers = workerPowers(w.id); } catch { /* capability read is display-only */ }
    return projectWorker(w, { powers, apiOnly: !!apiWorker(w.id) });
  }).filter(Boolean);
  async function refreshWorkersForWall() {
    const next = await Promise.all(workers.map(async (w) => {
      let caps = {};
      try { caps = await connectorCapabilities(w.id, { cwd: session && session.allowedCwd(), cortexMcp: cortexMcpForJob(), mcpStatus: () => installer.installedMcp() }); } catch { /* keep the capability-free entry */ }
      let powers = [];
      try { powers = workerPowers(w.id); } catch { /* no powers */ }
      return projectWorker(w, { caps, powers, apiOnly: !!apiWorker(w.id), authFailed: !!(apiAuth && apiAuth.has(w.id)) });
    }));
    workerView = next.filter(Boolean);
    wallBridge?.setWorkers(workerView);
  }
  const refreshConnectorDiagnostics = async () => {
    resetConnectorCache();
    await refreshWorkersForWall();
  };
  const setApiWorkerEnabled = (id, on) => {
    const w = workers.find((x) => x.id === id);
    if (!w) throw new Error('unknown API worker');
    w.enabled = on;
    const current = apiWorkerSettings.get() || {};
    apiWorkerSettings.set({ ...current, enabled: { ...(current.enabled || {}), [id]: on } });
    void refreshWorkersForWall();
  };
  const projects = createProjectStore(path.join(app.getPath('userData'), 'projects.json'));
  const profile = createUserProfile({ store: fileStore({ file: path.join(app.getPath('userData'), 'profile.json') }) });
  const userName = () => profile.info().userName;
  const setup = createSetup({ userData: dataDir, profile, projects });

  let session = null;
  // Usage probes need a trusted cwd before a project is opened. Use the most
  // recently saved project that still exists; never fall back to the app folder,
  // where the CLIs would show a trust prompt.
  const lastProjectCwd = () => {
    try {
      const list = projects.list();
      for (let i = list.length - 1; i >= 0; i--) {
        const dir = list[i] && list[i].path;
        try { if (dir && require('node:fs').statSync(dir).isDirectory()) return dir; } catch { /* project moved */ }
      }
    } catch { /* no project store yet */ }
    return null;
  };
  const usageCwd = () => (session && session.allowedCwd()) || lastProjectCwd();
  const ptyManager = createPtyManager({ spawnPty: nodePtySpawn, getAllowedCwd: () => session && session.allowedCwd() });
  const ptyWrite = ptyManager.write.bind(ptyManager);
  ptyManager.write = (paneId, text) => {
    if (paneId === 'cortex') cortexTrace?.input(text);
    return ptyWrite(paneId, text);
  };
  let haRemote = null;
  let editorControl = null;
  let limitCard = null;
  let haEvents = null;
  let haActions = null;
  let mcp = null;
  const mcpConfig = path.join(app.getPath('userData'), 'cortex-mcp.json');
  // Read the live Cortex endpoint lazily: the MCP server starts below, after the
  // job runner exists. A Freebuff job gets this exact server in its per-job config.
  const cortexMcpForJob = () => {
    try {
      const c = JSON.parse(require('node:fs').readFileSync(mcpConfig, 'utf8')).mcpServers.cortex;
      const token = String(c.headers.Authorization).replace(/^Bearer /, '');
      return c.url && token ? { url: c.url, token } : null;
    } catch { return null; }
  };
  const remote = { get prompt() { return cortexPrompt(userName()); }, getMcpConfig: () => (mcp ? mcpConfig : null), getSession: () => haRemote && haRemote.sessionId(), setSession: (id) => { if (haRemote) haRemote.setSessionId(id); }, getEngine: () => { try { const saved = JSON.parse(require('node:fs').readFileSync(path.join(app.getPath('userData'), 'cortex-engine.json'), 'utf8')).engine; return ENGINES.includes(saved) ? saved : 'claude'; } catch { return 'claude'; } } };
  const commandAdapter = createCommandAdapter();
  // A slow or dead internet path is named in the log, an in-app notice, Freebuff start errors and the phone/HA status.
  let netBad = false;
  const netHealth = createNetHealth({ confirm: 2, emit: (st) => { // two readings in a row (4 min): one slow sample flipped it about 40 times on 26 Nov
    cortexTrace?.event('net', st);
    const note = netHealth.note();
    if (note) { netBad = true; send('cortex:notify', { kind: 'info', message: `${note[0].toUpperCase()}${note.slice(1)}. Freebuff and Home Assistant may fail until it recovers.` }); }
    else if (netBad && st.status === 'ok') { netBad = false; send('cortex:notify', { kind: 'info', message: `Network back to normal (${st.ms} ms).` }); }
  } });
  netHealth.start();
  // Freebuff job homes a locked CLI kept from being deleted (5.4 GB by 26 Nov): cleared off the startup path.
  setTimeout(() => { require('./freebuff-job').pruneFreebuffTemp().then((n) => { if (n) cortexTrace?.event('cleanup', { freebuffTemp: n }); }, () => {}); }, 30000).unref();
  const runner = createJobRunner({ adapters: { 'app-shell': commandAdapter, ...createAdapters({
    mcpDir: path.join(app.getPath('userData'), 'job-mcp'), remote, cortexMcp: cortexMcpForJob,
    // Settings, Providers: the Anthropic key reaches Claude workers only when ticked there.
    claudeEnv: () => cortexKey.env('worker'),
    // keys for project MCP servers added from the Plugins drawer; safeStorage only
    mcpKeys: { env: (cwd, names) => installer.mcpKeyEnv(cwd, names), values: (cwd, names) => installer.mcpKeyValues(cwd, names) },
    codexEnv: () => openaiKey.env('worker'),
    localLlm: () => (llm.status() === 'connected' ? (llm.info().url || 'http://127.0.0.1:8080') : null),
    apiKeys: (id) => { const store = apiWorkerKeys[id]; return store ? store.get() : null; },
    apiUsage: (s) => cachingSend('snapshot', s),
    // a Freebuff job sees the same CLI footer a pane does: persist that reading for the gauge and list_workers
    freebuffUsage: (w) => cachingSend('snapshot', { source: 'freebuff-usage', health: 'ok', at: Date.now(), data: { windows: [w], capturedAt: new Date().toISOString() } }),
  }) }, getProjectPath: () => (session && session.allowedCwd()) || null, jobLogDir: path.join(dataDir, 'cortex-logs', 'jobs'),
  beforeEditorJob: () => restoreEditorWindow(),
  networkNote: () => netHealth.note(),
  readFreebuffUsed: async () => { const w = await freebuffBalance.runOnce(); return w && w[0] && Number.isFinite(w[0].used) ? w[0].used : null; },
  // Opens Unreal or Blender before an editor job when Settings, Editors allows it.
  ensureEditor: async (kind, job, log) => {
    if (!editorControl || !editorControl.enabled()) return null;
    const s = await editorControl.status(kind);
    if (s.state === 'ready') {
      // A config or C++ change since Cortex opened the editor does not reach it (D-87, 15 Nov): reopen it fresh.
      const mine = kind === 'unreal' && editorControl.openedByCortex(kind);
      const otherMap = mine && job.map && editorControl.mapOf(kind) !== job.map ? `the job needs ${job.map}` : null;
      const stale = otherMap || (mine ? staleEditorChange(runner.list(), editorControl.openedAt(kind)) : null);
      if (!stale) return { ok: true };
      log(`restarting ${EDITOR_LABEL[kind]}: ${otherMap || `${stale} changed since it opened`}`);
      const c = await editorControl.close(kind, { save: lastEditorJobClean(runner.list(), kind) });
      if (!c.ok) { log(`${EDITOR_LABEL[kind]} not restarted: ${c.reason}`); return { ok: true }; }
      try { cortexEngine?.queueLine(`[editor] ${EDITOR_LABEL[kind]} restarted before job ${job.id}: ${otherMap || `${stale} changed since it opened`}.`); } catch { /* pane gone */ }
    }
    log(`opening ${EDITOR_LABEL[kind]}${job.map ? ` on ${job.map}` : ''} (up to 4 min)`);
    const r = await editorControl.open(kind, job.map ? { map: job.map } : {});
    log(r.ok ? `${EDITOR_LABEL[kind]} ready` : `${EDITOR_LABEL[kind]} did not open: ${r.reason}`);
    send('editor:update', await editorControl.status(kind));
    return r;
  },
  // Build jobs: close an Unreal Editor Cortex opened first (saving only after a clean editor job).
  closeEditorForBuild: async (job, log) => {
    if (!editorControl || !editorControl.openedByCortex('unreal')) return null;
    log(`closing ${EDITOR_LABEL.unreal} before the build`);
    const r = await editorControl.close('unreal', { save: lastEditorJobClean(runner.list(), 'unreal') });
    log(r.ok ? `${EDITOR_LABEL.unreal} closed${r.saved ? ' (changes saved)' : ''}` : `${EDITOR_LABEL.unreal} not closed: ${r.reason}`);
    send('editor:update', await editorControl.status('unreal'));
    return r;
  },
  cortexActive: () => {
    try { const info = cortexEngine && cortexEngine.info(); return info ? !info.resting : null; } catch { return null; }
  } });
  const jobJournal = createJobJournal({ file: path.join(app.getPath('userData'), 'job-journal.json') });
  const delegateJournal = createDelegateJournal({ file: path.join(app.getPath('userData'), 'delegate-journal.json'), onRecord: (entry) => send('delegates:update', entry) });
  try { runner.restore(jobJournal.load()); } catch { /* a corrupt journal must not stop the app */ }
  let taskStore = null;
  const taskState = () => (taskStore
    ? { summary: taskStore.summary(), tasks: taskStore.list({ includeArchived: true }), recent: taskStore.recent(12) }
    : { summary: { ready: 0, running: 0, blocked: 0, awaiting_review: 0, completed: 0, total: 0, archived: 0 }, tasks: [], recent: [] });
  taskStore = createTaskStore({
    onChange: () => send('tasks:update', taskState()),
    onAccept: createPlanTicker({ getProjectPath: () => (session && session.allowedCwd()) || null }),
  });
  // Answers go straight to Cortex as a wake line; answering also clears a paused run.
  const decisions = createDecisionStore({
    getProjectPath: () => (session && session.allowedCwd()) || null,
    onChange: (state) => { send('decisions:update', state); try { if (phoneAlerts) phoneAlerts.decisions(state.open); } catch { /* best effort */ } },
    onAnswer: (d) => {
      if (d.blocking) paused = false;
      { const c = clearPush(d.id); void ha.notify(c.title, c.message, c.data).catch(() => false); }
      if (limitCard && limitCard.handle(d)) return; // the app's own card: nothing to tell Cortex
      if (d.app && d.app.handler === 'editor-enable' && String(d.answer && d.answer.optionId) === '1' && editorControl) {
        // Cortex also gets the answer line below; the [editor] line follows when the editor is up.
        const kind = d.app.kind;
        editorControl.setConfig({ editorAuto: true });
        void editorControl.open(kind, { file: d.app.file || null })
          .then((r) => { try { cortexEngine?.queueLine(`[editor] ${EDITOR_LABEL[kind]} ${r.ok ? 'is open and ready' : `did not open: ${r.reason}`}.`); } catch { /* pane gone */ } return editorControl.status(kind); })
          .then((s) => send('editor:update', s)).catch(() => {});
      }
      if (d.app && d.app.handler === 'autopilot-start' && String(d.answer && d.answer.optionId) === '1' && !runs.status()) {
        // Cortex asked with start_run; the run begins only on the user's yes (or their standing rule).
        try { runs.start(d.app.goal); autopilot.started(d.app.goal); } catch { /* app still starting: the answer line still goes */ }
      }
      if (haUsage) haUsage.changed();
      try { if (cortexEngine) cortexEngine.queueLine(answerLine(d, userName())); } catch { /* the card still shows the answer */ }
    },
  });
  runner.onUpdate(() => { try { taskStore.syncJobs(runner.list()); } catch { /* the next event retries */ } });
  runner.onUpdate(() => jobJournal.save(runner.list()));
  editorControl = createEditorControl({
    spawn: require('node:child_process').spawn, execFile: require('node:child_process').execFile,
    probeTcp, probeProcess, findUnreal: findUnrealMcp,
    getProjectPath: () => (session && session.allowedCwd()) || null,
    store: fileStore({ file: path.join(app.getPath('userData'), 'editor-control.json') }),
    isBusy: (k) => runner.list().some((j) => j.state === 'running' && (j.powers || []).includes(k)),
    saveUnreal: createUnrealSaver({ findUnreal: findUnrealMcp, getProjectPath: () => (session && session.allowedCwd()) || null }),
    onClose: (kind, r, o) => cortexTrace?.event('editor', { action: 'close', kind, save: o.save, ok: !!(r && r.ok), saved: r && r.saved, already: r && r.already, blocked: r && r.blocked, reason: r && r.reason }),
  });
  const editorIdle = createEditorIdleCloser({
    editor: editorControl, listJobs: () => runner.list(),
    onBlocked: (k, r) => { try { decisions.ask({ question: r.reason, kind: 'blocker', options: [{ label: 'Done, continue' }] }); } catch { /* no project */ } },
  });
  runner.onUpdate(() => editorIdle.check());
  runner.onUpdate(createJobNotifier({
    Notification,
    labelOf: (id) => (workers.find((w) => w.id === id) || {}).label || id,
    onClick: (id) => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } send('jobs:open', id); },
  }));
  runner.onUpdate(() => { if (haUsage) haUsage.changed(); });
  runner.onUpdate((job) => {
    // CLI workers on a saved API key (Claude workers, codex) are turned off when that key runs out of credit.
    if (job && job.state === 'error' && /^(claude-|codex$)/.test(job.worker) && isBillingError(job.error)) {
      apiAuth.mark(job.worker, { status: 402, source: 'job', error: job.error, reason: BILLING_REASON });
      return;
    }
    if (!job || !apiWorker(job.worker) || job.state !== 'error' || !isAuthError(job.error)) return;
    apiAuth.mark(job.worker, { status: authStatusOf(job.error), source: 'job', error: job.error });
  });
  const userData = app.getPath('userData');
  // Settings, Cortex: a redacted health check and logs for bug reports; keys removed by value and shape.
  const debugBundle = createDebugBundle({
    dataDir: userData, logsDir: path.join(userData, 'cortex-logs'), version: app.getVersion(),
    currentLog: () => cortexTrace && cortexTrace.info().file,
    secrets: () => [cortexKey.get(), openaiKey.get(), ...Object.values(apiWorkerKeys).map((k) => { try { return k.get(); } catch { return null; } }), (cortexMcpForJob() || {}).token],
    health: async () => {
      const eng = cortexEngine ? cortexEngine.info() : {};
      let disk = null;
      try { const s = await require('node:fs').promises.statfs(userData); disk = `${Math.round((s.bavail * s.bsize) / 1e9)} GB free`; } catch { /* unknown */ }
      const editors = {};
      for (const k of ['unreal', 'blender']) { try { editors[k] = (await editorControl.status(k)).state; } catch { editors[k] = 'unknown'; } }
      return {
        engine: eng.engine, startup: eng.startup, wakeState: eng.wakeState, cortexDown: eng.cortexDown, contextTokens: eng.contextTokens,
        workers: Object.fromEntries(workers.filter((w) => w.id !== 'cortex').map((w) => [w.id, probe.isAvailable(w.id) ? 'ready' : (probe.reasonFor(w.id) || 'not available')])),
        cortexMcp: mcp ? 'running' : 'not running',
        anthropic: cortexKey.status().configured ? (cortexKey.status().baseUrl ? 'gateway' : 'API key') : 'Claude Code login',
        editors, disk,
      };
    },
  });
  const installer = createInstaller({ claudeHome: path.join(os.homedir(), '.claude'), getProjectPath: () => (session && session.allowedCwd()) || null, keyStore: createSafeStorageStore({ file: path.join(userData, 'mcp-keys.json'), safeStorage }), keyFileExists: () => require('node:fs').existsSync(path.join(userData, 'mcp-keys.json')) });
  const cortexKey = createCortexKey({ store: createSafeStorageStore({ file: path.join(userData, 'cortex-key.json'), safeStorage }), settings: fileStore({ file: path.join(userData, 'anthropic-provider.json') }), fetch });
  const openaiKey = createCortexKey({ provider: 'openai', store: createSafeStorageStore({ file: path.join(userData, 'openai-key.json'), safeStorage }), settings: fileStore({ file: path.join(userData, 'openai-provider.json') }), fetch });
  const haStore = createSafeStorageStore({ file: path.join(userData, 'home-assistant.json'), safeStorage });
  const ha = createHomeAssistant({ store: haStore, fetch, emit: cachingSend, onResult: (kind, r) => cortexTrace?.event('ha', { kind, ...r, ...(r && !r.ok && netHealth.note() ? { net: netHealth.note() } : {}) }) });
  const llm = createLocalLlm({ store: createJsonStore({ file: path.join(userData, 'local-llm.json') }), fetch, emit: cachingSend });
  const gemini = createGeminiImage({ store: createSafeStorageStore({ file: path.join(userData, 'gemini.json'), safeStorage }), counter: fileStore({ file: path.join(userData, 'gemini-count.json') }), fetch });
  const runs = createRunTracker();
  let paused = false; // set by Cortex notify paused, cleared by done/info or when the run ends
  haRemote = createHaRemote({ ha, runner, store: fileStore({ file: path.join(userData, 'ha-remote.json') }),
    onDecide: (id, optionId) => decisions.answer(id, { optionId }).answer.label });
  haEvents = createHaJobEvents({ ha, runner });
  // Phone buttons answer cards directly over HA's WebSocket: no automation or helper needed.
  haActions = createHaActions({
    getConfig: () => { try { return haStore.get(); } catch { return null; } },
    onDecide: (id, optionId) => decisions.answer(id, { optionId }),
  });
  haUsage = createHaUsage({
    ha,
    getStatus: () => {
      const run = runs.status();
      const jobs = runner.list().filter((j) => j.state === 'running' || j.state === 'queued').length;
      return { state: run && paused ? 'paused' : run || jobs ? 'working' : 'idle', jobs, run_goal: run ? String(run.goal).slice(0, 200) : '' };
    },
  });
  const capture = createCapture({ desktopCapturer, getProjectPath: () => (session && session.allowedCwd()) || null });
  // toast + Windows notification + Home Assistant push; each channel is best effort
  const pausedCards = createPausedCards({ decisions });
  const notify = async ({ kind, message, decision = null }) => {
    paused = kind === 'paused';
    if (kind === 'paused' && !decision) pausedCards.ensure(message);
    if (haUsage) haUsage.changed();
    send('cortex:notify', { kind, message });
    // Housekeeping (context compaction, fresh session) stays in the app: no Windows or phone notification.
    if (kind === 'info' && /^(Cortex context was|Started a fresh Cortex session)/.test(String(message))) return;
    try { if (Notification.isSupported()) new Notification({ title: 'Cortex', body: message, icon: APP_ICON }).show(); } catch { /* best effort */ }
    if (decision) { const p = haDecisionPush(decision, phonePush ? phonePush.devicesWithPush().length : 0); if (p) await ha.notify(p.title, p.message, p.data).catch(() => false); }
    else await ha.notify('Cortex', message).catch(() => false);
  };

  const voice = createVoice({ store: fileStore({ file: path.join(userData, 'voice.json') }), getGroqKey: () => { try { return groqKeys.get(); } catch { return null; } } });
  // System tab: host latency, GPU load and an uplink-down alert (gateway slow while the LAN is fast).
  const netsys = createNetSys({ execFile: require('node:child_process').execFile, store: fileStore({ file: path.join(userData, 'netsys.json') }),
    extraHosts: () => { const h = ha.info().host; return h ? [{ name: 'Home Assistant', host: String(h).replace(/:\d+$/, ''), role: 'lan' }] : []; },
    emit: (s) => send('netsys:update', s), notify: (n) => { void notify(n); } });
  app.whenReady().then(() => netsys.start()).catch(() => {});
  // Floating status orb (Settings, Cortex): decisions, run and job state, and voice at a glance.
  let voiceState = null;
  const orb = createOrbWindow({ BrowserWindow, screen, store: fileStore({ file: path.join(userData, 'orb.json') }),
    getFacts: () => {
      const jobs = runner.list();
      return { decisions: decisions.list().open.length, paused: paused && !!runs.status(), voice: voiceState,
        running: jobs.filter((j) => j.state === 'running').length, queued: jobs.filter((j) => j.state === 'queued').length };
    },
    onOpen: () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } },
    // The orb stays out of the way of a visible Cortex window (it covered the chat's Send button, 30 Nov).
    getAppBounds: () => (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? win.getBounds() : null) });
  app.whenReady().then(() => orb.start()).catch(() => {});

  // MCP server first, so the advisor pane launches with --mcp-config; without it Cortex just has no delegate tools
  const probe = probeWorkers({ localLlmUp: () => llm.status() === 'connected', hasApiKey: (id) => { const store = apiWorkerKeys[id]; return !!(store && store.get()); },
    env: paneEnv(process.env, {}),
    hasSavedKey: (w) => Object.keys((w === 'codex' ? openaiKey : cortexKey).env('worker')).length > 0,
    onSignIn: (w, ok) => {
      const had = apiAuth.get(w);
      if (ok) { if (had && had.source === 'cli-status') apiAuth.clear(w); } else if (!had) {
        const cli = w === 'codex' ? 'codex' : 'claude';
        apiAuth.mark(w, { source: 'cli-status', reason: `signed out: run ${cli === 'codex' ? 'codex login' : 'claude auth login'} in a terminal to sign in` });
      }
    },
  }); // background --version and sign-in checks, no task text; never awaited
  // Signing in (or saving a key) is noticed within a minute; a failed job may mean the login has ended.
  const CLI_LOGINS = ['claude-sonnet', 'claude-haiku', 'codex'];
  setInterval(() => { if (CLI_LOGINS.some((w) => apiAuth.get(w)?.source === 'cli-status')) void probe.checkSignIns(); }, 60000).unref();
  runner.onUpdate((job) => { if (job && job.state === 'error' && CLI_LOGINS.includes(job.worker)) void probe.checkSignIns(); });
  try { mcp = await startCortexMcp({ connectorStatus: (id, o) => connectorCapabilities(id, { ...o, mcpStatus: () => installer.installedMcp() }), runner, workers, isAvailable: probe.isAvailable, probeReason: probe.reasonFor, configPath: mcpConfig, capture, gemini, notify, runs, getProjectPath: () => (session && session.allowedCwd()) || null, getQuota: () => quotaFromSnapshots(cache.list()), getActiveEngine: () => remote.getEngine(), getAuthFailure: (id) => apiAuth.get(id), getCortexMcp: cortexMcpForJob, summarize: (job) => groqSummary.forJob(job, (session && session.allowedCwd()) || null), delegateJournal, tasks: taskStore, decisions, editor: editorControl, commands: commandAdapter, showCard: (c) => { try { const image = c.image ? evidence.resolve(c.image) : null; if (c.image && !image) return { error: 'image must be a picture under Docs/evidence or .cortex/captures' }; return addCard({ title: c.title, text: c.text || '', image: image ? c.image : null, thumb: image ? evidence.thumbOf(c.image) : null }); } catch { return { error: 'the app is still starting' }; } } }); } catch (e) { console.warn('cortex mcp:', e.message); }
  // Copilot adds and retires models often; say so instead of routing to a dead id.
  void probe.ready.then(() => {
    if (!probe.isAvailable('copilot')) return;
    require('node:child_process').execFile(require('./session').resolveCommand('copilot'), ['help', 'config'], { windowsHide: true, timeout: 20000 }, (err, out) => {
      if (err) return;
      const d = require('./job-adapters').copilotModelDrift(out);
      // Say it once per change, not on every launch (it repeated on 11 and 12 Nov).
      const driftStore = fileStore({ file: path.join(app.getPath('userData'), 'copilot-models.json') });
      const sig = d ? JSON.stringify([d.added, d.removed]) : '';
      if (d && (driftStore.get() || {}).sig === sig) return;
      if (d) driftStore.set({ sig });
      if (d && (d.added.length || d.removed.length)) void notify({ kind: 'info', message: `Copilot models changed: ${d.added.length ? `new ${d.added.join(', ')}` : ''}${d.added.length && d.removed.length ? '; ' : ''}${d.removed.length ? `gone ${d.removed.join(', ')}` : ''}. Update the Copilot tiers.`.slice(0, 300) }).catch(() => {});
    });
  });
  void probe.ready.then(() => {
    const rows = workers.filter((w) => w.id !== 'cortex').map((w) => ({ id: w.id, available: probe.isAvailable(w.id), ...(probe.reasonFor(w.id) ? { reason: probe.reasonFor(w.id) } : {}) }));
    for (const w of workers) { const r = probe.reasonFor(w.id); if (r) w.reason = r; else delete w.reason; }
    cortexTrace?.event('workers', rows);
  });
  // codex gets url from the config file and the token through its pane env only (bearer_token_env_var)
  const makeAdvisor = (engine) => {
    const spec = buildAdvisor(engine);
    // Settings, Cortex: a saved Anthropic key replaces Claude Code's own login for the Cortex pane only.
    const extra = String(engine).startsWith('claude') ? cortexKey.env('cortex') : engine === 'codex' ? openaiKey.env('cortex') : {};
    return Object.keys(extra).length ? { ...spec, launch: { ...spec.launch, env: { ...(spec.launch.env || {}), ...extra } } } : spec;
  };
  const buildAdvisor = (engine) => {
    const model = 'DeepSeek V4.1 Flash';
    const copilotConfig = path.join(dataDir, 'copilot-mcp.json');
    if (!mcp) return advisorSpec({ engine, freebuff: { model } });
    let c = null;
    try { c = JSON.parse(require('node:fs').readFileSync(mcpConfig, 'utf8')).mcpServers.cortex; } catch { /* no tools for freebuff */ }
    const tools = c ? { url: c.url, token: String(c.headers.Authorization).replace(/^Bearer /, '') } : undefined;
    return advisorSpec({
      engine, mcpConfig, mcp: tools, userName: userName(),
      copilotConfig,
      freebuff: { model, ...(tools ? { prepare: (cwd) => prepareFreebuffEngine({ projectPath: cwd, mcp: tools, model }) } : {}) },
    });
  };
  const engineStore = fileStore({ file: path.join(app.getPath('userData'), 'cortex-engine.json') });
  const savedState = engineStore.get() || {};
  if (savedState.auto === true && ENGINES.includes(savedState.engine) && !['claude', 'claude-fable'].includes(savedState.engine)) engineStore.set({ ...savedState, engine: 'claude' });
  const savedEngine = (engineStore.get() || {}).engine;
  const initialEngine = ENGINES.includes(savedEngine) ? savedEngine : 'claude';
  cortexTrace?.event('session', { engine: initialEngine });
  let onCortexStart = () => {};
  session = createSession({
    projects, workers, advisor: makeAdvisor(initialEngine), ptyManager,
    readScreen: () => (cortexScreen && cortexScreen.screen ? cortexScreen.screen.snapshot() : null),
    onAdvisorStart: () => onCortexStart(),
    onHandshakeSubmitted: () => cortexEngine?.handshakeSubmitted(),
    onHandshakeAccepted: (evidence) => cortexEngine?.handshakeAccepted(evidence),
    onHandshakeUncertain: (reason) => cortexEngine?.handshakeUncertain(reason),
    onPromptError: (detail) => cortexEngine?.promptFailed(detail),
    onStartupEvent: (event) => cortexTrace?.event('startup', event),
    onStartupBlocked: (reason) => cortexEngine?.startupBlocked(reason),
  });
  cortexEngine = createCortexEngine({
    store: engineStore, restart: (e) => session.restartAdvisor(makeAdvisor(e)), send,
    seatsLine: () => {
      const live = runner.list().filter((j) => j.state === 'running');
      const fb = 3 - live.filter((j) => j.worker === 'freebuff').length;
      const reads = 3 - live.filter((j) => j.mode === 'read').length;
      const free = [fb > 0 && `freebuff ${fb} of 3`, reads > 0 && `read ${reads} of 3`, !runner.editorBusy() && editorControl && editorControl.enabled() && 'unreal editor (the app opens it)'].filter(Boolean);
      return free.length ? `Free seats: ${free.join(', ')}.` : '';
    },
    // An engine whose CLI failed the startup probe is never an auto-switch target.
    isAvailable: (e) => probe.isAvailable(String(e).startsWith('claude') ? 'claude-sonnet' : e),
    notify: ({ message }) => notify({ kind: 'info', message }),
    resendHandshake: () => session.resendHandshake(),
    onWake: (event) => cortexTrace?.event('wake', event),
    summarize: (job) => groqSummary.forJob(job, (session && session.allowedCwd()) || null),
    // the one thing typed into the Cortex pane: a job report, only after the pane has gone quiet
    write: (text) => { try { if (session && session.current()) ptyManager.write('cortex', text); } catch { /* pane gone */ } },
  });
  onCortexStart = () => cortexEngine.beginStartup();
  cortexEngine.hydrateJobs(runner.list());
  cortexEngine.start();
  runner.onCooldownEnd((worker) => cortexEngine?.onWorkerAvailable(worker));
  runner.onUpdate((job) => { cortexEngine.onJob(job); cortexEngine.onJobs(runner.list()); });
  const tracedJobs = new Set(); // a finished job updates again when read or reviewed: trace its end once
  runner.onUpdate((job) => {
    if (job && ['done', 'error', 'timeout', 'cancelled'].includes(job.state) && !tracedJobs.has(`${job.id}:${job.state}`)) {
      tracedJobs.add(`${job.id}:${job.state}`);
      cortexTrace?.event('job', { id: job.id, worker: job.worker, state: job.state, model: job.model, summary: job.summary, error: job.error });
    }
  });
  const loadProject = session.load;
  let usageProbe = null;
  session.load = (id) => {
    runner.cancelAll();
    const r = loadProject(id);
    cortexTrace?.event('project', { id: r.project.id, path: r.project.path });
    try { taskStore.open(r.project, runner.list()); } catch { /* a corrupt task file must not block the project */ }
    send('tasks:update', taskState());
    // Decisions live in the project folder: without this the window kept the list it read
    // before any project was loaded (13 Nov: six open cards, Your input showed none).
    try { send('decisions:update', decisions.list()); } catch { /* the next change sends it */ }
    resetConnectorCache();
    if (usageProbe) setTimeout(() => void usageProbe.runOnce(), 5000);
    void refreshWorkersForWall();
    setTimeout(() => { void readPlanForWall().catch(() => {}); }, 0);
    wallBridge?.publish({ immediate: true });
    return r;
  };

  ptyManager.onData((id, chunk) => { cortexEngine.onPaneData(id, chunk); if (id === 'cortex') cortexTrace?.output(chunk); });
  // Readiness is matched on the rendered advisor screen, never the raw stream.
  cortexScreen = attachPaneScreen({ ptyManager, paneId: 'cortex', onScreen: (view) => { cortexEngine.onScreenData('cortex', view); session.onScreen(view); } });
  const paneUsage = createPaneUsage({ ptyManager, emit: cachingSend });
  const copilotCredits = createCopilotCredits({ emit: cachingSend, getAllowance: () => (fileStore({ file: path.join(dataDir, 'copilot-credits.json') }).get() || {}).allowance });
  copilotCredits.start();
  usageProbe = createUsageProbe({ spawnPty: nodePtySpawn, resolve: resolveCommand, makeEnv: () => paneEnv(process.env, {}), getProjectPath: usageCwd, emit: cachingSend,
    // A signed-out CLI shows as Sign-in needed (Setup check, list_workers); a good probe or job clears it.
    onSignedOut: (cli) => { const id = CLI_WORKER[cli]; if (id) apiAuth.mark(id, { source: 'usage-probe', error: `${cli} is signed out: run ${cli} once in a terminal to sign in` }); },
    onSignedIn: (cli) => { const id = CLI_WORKER[cli]; if (id && apiAuth.get(id)?.source === 'usage-probe') apiAuth.clear(id); },
    logFail: (cli, tail) => { try { require('node:fs').writeFileSync(path.join(app.getPath('userData'), `usage-probe-${cli}.log`), `${new Date().toISOString()}\n${tail}`); } catch { /* best effort */ } } });
  usageProbe.start();
  runner.onUpdate((job) => { if (job && job.worker === 'antigravity' && job.state === 'done') { usageProbe.signedIn('agy'); if (apiAuth.get('antigravity')?.source === 'usage-probe') apiAuth.clear('antigravity'); } });
  const groqUsageProbe = createGroqUsageProbe({
    getKey: () => groqKeys.get(), getSettings: () => groqSummaryStore.get() || {},
    coolingUntil: () => (runner.coolingUntil ? runner.coolingUntil('groq') : 0),
    emit: (s) => cachingSend('snapshot', s), auth: apiAuth,
  });
  groqUsageProbe.start();
  const zaiUsageProbe = createApiUsageProbe({
    file: path.join(dataDir, 'zai-usage.json'),
    getKey: () => apiWorkerKeys.zai.get(),
    emit: (s) => cachingSend('snapshot', s), auth: apiAuth,
  });
  void zaiUsageProbe.runOnce();
  const probeApiWorkerKey = async (id) => {
    const key = apiWorkerKeys[id]?.get();
    if (id === 'zai') {
      apiAuth.clear(id);
      if (key) await zaiUsageProbe.runOnce({ force: true });
      return;
    }
    await probeApiKey({ id, key, chat: apiChat, auth: apiAuth });
  };

  const inv = inventory({ getProjectPath: () => { const c = session && session.allowedCwd(); return c || null; } });
  const freebuffBalance = createFreebuffUsage({ emit: cachingSend, modelName: freebuffModelName });

  // Only these two fixed names under <project>/.cortex are ever read here.
  const readCortexDoc = async (name) => {
    const root = session && session.allowedCwd();
    if (!root) return null;
    try { return (await require('node:fs/promises').readFile(path.join(root, '.cortex', name), 'utf8')).slice(0, 20000); } catch { return null; }
  };
  const readPlan = () => readCortexDoc('plan.md');
  const readSummary = () => readCortexDoc('summary.md');
  // Cards Cortex shows the user (show_card): the newest 6, in memory only.
  let cards = [];
  const addCard = (c) => { cards = [{ ...c, at: Date.now() }, ...cards].slice(0, 6); send('cards:update', cards); return { shown: true }; };
  const evidence = createEvidence({ getProjectPath: () => (session && session.allowedCwd()) || null,
    makeThumb: (abs) => { const img = nativeImage.createFromPath(abs); return img.isEmpty() ? null : `data:image/jpeg;base64,${img.resize({ width: 480 }).toJPEG(72).toString('base64')}`; } });
  app.whenReady().then(() => protocol.handle('cortex-evidence', (req) => {
    let rel = '';
    try { rel = decodeURIComponent(new URL(req.url).pathname.replace(/^\/+/, '')); } catch { /* bad url */ }
    const abs = evidence.resolve(rel);
    if (!abs) return new Response('not found', { status: 404 });
    return net.fetch(require('node:url').pathToFileURL(abs).toString(), { headers: req.headers });
  })).catch(() => {});
  const autopilot = createAutopilot({
    runs, engine: cortexEngine, runner, readPlan,
    notify: (n) => { try { if (phoneAlerts) phoneAlerts.runEnded(n); } catch { /* best effort */ } return notify(n); },
    isPaused: () => paused, clearPaused: () => { paused = false; },
    userName: () => userName(),
    cortexRunning: () => ptyManager.state('cortex') === 'running' && !cortexEngine.info().cortexDown,
  });
  autopilot.start();
  // Watchdog: on 2026-11-08 a failed engine switch left the app without a
  // Cortex pane for 3.7 hours and nobody was told.
  let cortexDownSince = null;
  let downReminded = false;
  limitCard = createLimitCard({ decisions, engine: cortexEngine, notify, labelOf: (e) => ENGINE_MODEL[e] || e });
  const watchdog = setInterval(() => {
    try { limitCard.check(); } catch (e) { console.warn('limit card:', e && e.message); }
    try {
      // A running pane stuck at startup (a trust or login prompt) is down too:
      // on 2026-11-09 Copilot waited 7h50m on "trust this folder?" unnoticed.
      const info = cortexEngine.info();
      const stuck = info.startup === 'blocked' || info.startup === 'error';
      const up = !session || !session.allowedCwd() || (ptyManager.state('cortex') === 'running' && !stuck);
      if (up) { cortexDownSince = null; downReminded = false; cortexEngine.setCortexDown(false); return; }
      if (cortexDownSince === null) cortexDownSince = Date.now();
      if (Date.now() - cortexDownSince >= 2 * 60 * 1000 && !cortexEngine.info().cortexDown) {
        cortexEngine.setCortexDown(true);
        void notify({ kind: 'paused', message: stuck
          ? `Cortex on ${info.engine} is stuck at startup: ${info.startupDetail || info.startup}. Answer it in the Cortex pane, or pick another engine.`
          : `Cortex is not running (engine ${info.engine}). Pick an engine in the Cortex menu or restart the app.` }).catch(() => {});
      }
      // One reminder at 10 minutes: the first notice is easy to miss when away (phone push via HA).
      if (!downReminded && Date.now() - cortexDownSince >= 10 * 60 * 1000) {
        downReminded = true;
        void notify({ kind: 'paused', message: `Cortex has been down for 10 minutes (engine ${info.engine}${stuck ? `, stuck at startup: ${info.startupDetail || info.startup}` : ''}). Nothing is being worked on.` }).catch(() => {});
      }
    } catch (e) { console.warn('cortex watchdog:', e && e.message); }
  }, 30000);
  watchdog.unref();
  const opusMeter = createCortexMeter();
  const contextTimer = setInterval(() => {
    const root = session && session.allowedCwd();
    const claudeEngine = String(cortexEngine.info().engine).startsWith('claude');
    (root && claudeEngine ? refreshCortexContext(root, cortexEngine) : Promise.resolve(cortexEngine.setContextTokens(null))).catch(() => {});
    (root && claudeEngine ? opusMeter.read(root) : Promise.resolve(null)).then((m) => cortexEngine.setOpusMeter(m)).catch(() => {});
  }, 60000);
  contextTimer.unref();

  const readPlanForWall = async () => {
    const text = await readPlan();
    wallBridge?.setPlan(text);
    return text;
  };
  const cli = createCliUpdates({ runner });
  cli.start();
  const updates = createAppUpdate({
    userData: dataDir,
    getVersion: () => app.getVersion(),
    // The GitHub releases carry a Windows installer only; Mac and Linux builds update by hand for now.
    defaultSource: process.platform === 'win32' ? 'https://github.com/theantipopau/Cortex/releases/latest/download' : '',
    runner, ptyManager, runs, session,
    isAdvisorBusy: () => {
      try { return cortexEngine.info().busy === true; } catch { return true; }
    },
    closeIdleSession: () => {
      const cur = session && typeof session.current === 'function' ? session.current() : null;
      const advisor = cur && Array.isArray(cur.panes) ? cur.panes.find((p) => p && p.kind === 'advisor') : null;
      if (advisor) ptyManager.close(advisor.paneId);
    },
    quit: () => app.quit(),
    emit: (state) => send('update:state', state),
  });
  updates.start();
  const telemetry = createTelemetryCollector({
    app,
    projectPath: () => (session && session.allowedCwd()) || null,
    send,
  });
  const neuralVoice = createNeuralVoice({ dir: path.join(app.getPath('userData'), 'neural-voice'), execFile: require('node:child_process').execFile, spawn: require('node:child_process').spawn });
  // Cortex on the phone: read-only answers about live state, spoken in the JARVIS voice (phone-server.js).
  const phoneAssistant = createPhoneAssistant({
    getState: () => phoneState(), // defined below; called only once a phone asks
    local: { available: () => llm.status() === 'connected', chat: async (messages, { signal }) => (await localChat({ base: llm.info().url || 'http://127.0.0.1:8080', messages, maxTokens: 300, signal })).text },
    groq: ({ messages, signal }) => groqChat({ key: groqKeys.get(), messages, signal }),
  });
  const cortexChat = createCortexChat({ getProjectPath: () => (session && session.allowedCwd()) || null });
  // Web Push to paired phones: VAPID private key only through safeStorage (phone-push.js).
  phonePush = createPhonePush({ store: fileStore({ file: path.join(userData, 'phone-push.json') }), safeStorage });
  phoneAlerts = createPhoneAlerts({ push: phonePush });
  // 3.1.7 (R7): decisions already open were pushed before the restart.
  try { phoneAlerts.seed({ decisions: decisions.list().open }); } catch { /* best effort */ }
  const phone = createPhoneServer({
    store: fileStore({ file: path.join(userData, 'phone.json') }), assistant: phoneAssistant, push: phonePush,
    transcribe: (buf, mime) => voice.transcribe(buf, mime),
    // Kokoro when installed and chosen; otherwise the phone falls back to its own British voice.
    speak: (text) => { const v = voice.info(); return v.neural ? neuralVoice.speak(text, v.neuralVoice) : { error: 'neural voice is off in Settings, Voice' }; },
    // 3.1.6 phone app: the same services the desktop uses. attentionStore and cortexEngine are made
    // later in start(), so they are read when a phone asks, not now.
    cortex: {
      attention: {
        list: () => { try { return attentionStore.snapshot().items.filter((i) => i.state === 'active'); } catch { return []; } },
        acknowledge: (id) => { try { const i = attentionStore.snapshot().items.find((x) => x.id === id); return !!(i && attentionStore.acknowledge({ id, fingerprint: i.fingerprint })); } catch { return false; } },
      },
      decisions: {
        list: () => { try { return decisions.list().open; } catch { return []; } },
        answer: (id, optionId) => { try { return !!decisions.answer(id, { optionId }); } catch { return false; } },
      },
      chat: {
        read: () => { try { return cortexChat.read().messages || []; } catch { return []; } },
        send: (text) => !!(cortexEngine && cortexEngine.queueLine(text, { user: true })),
      },
      jobs: { list: () => runner.list() },
    },
  });
  if (phone.info().enabled) void phone.setEnabled(true).then((i) => { if (i.error) console.warn(`phone link: ${i.error}`); });
  // Home Assistant voice (Wyoming: speech-to-text + the JARVIS voice) and read-only Cortex tools for HA's AI.
  // Only the Home Assistant machine from Settings, Connections (and this PC) may connect.
  const haAllow = createHaAllow({ getUrl: () => ha.info().url });
  const phoneState = () => ({
    project: (() => { try { const c = session && session.current(); return c && c.project ? c.project.name : null; } catch { return null; } })(),
    engine: cortexEngine ? cortexEngine.info() : null, jobs: runner.list(), telemetry: telemetry.snapshot(),
    decisions: (() => { try { return decisions.list().open; } catch { return []; } })(), run: runs.status(), ha: ha.status(), net: netHealth.note(),
  });
  const haVoice = createWyomingServer({
    store: fileStore({ file: path.join(userData, 'ha-voice.json') }), allow: haAllow,
    transcribe: (wav) => voice.transcribe(wav, 'audio/wav'),
    speak: (text, name) => neuralVoice.speak(text, name || voice.info().neuralVoice),
    fx: () => voice.info().jarvis,
  });
  const haTools = createHaTools({ store: fileStore({ file: path.join(userData, 'ha-tools.json') }), allow: haAllow, getState: phoneState });
  for (const [name, svc] of [['Home Assistant voice', haVoice], ['Home Assistant tools', haTools]]) {
    if (svc.info().enabled) void svc.setEnabled(true).then((i) => { if (i.error) console.warn(`${name}: ${i.error}`); });
  }
  registerIpc({ onInstall: (e) => cortexTrace?.event('install', e),
    telemetry,
    cli, updates, setup, migration, cortexEngine, profile, ipcMain, ha, haRemote, llm, gemini, runner, runs, autopilot, readPlan: readPlanForWall, readSummary, orb, voice, netsys, neuralVoice, phone, phonePush, haVoice, haTools, assistant: phoneAssistant, cortexChat, readCortexDoc: (n) => (['CORTEX.md', 'plan.md', 'summary.md'].includes(n) ? readCortexDoc(n) : null), listCards: () => cards, setVoiceState: (s) => { voiceState = s === 'listening' || s === 'speaking' ? s : null; orb.refresh(); }, listEvidence: (n) => evidence.list(n),
    // Each run links to the newest job that wrote into its folder (its changedFiles), for the job's summary.
    listEvidenceRuns: () => { const jobs = runner.list().filter((j) => Array.isArray(j.changedFiles)).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)); return evidence.runs().map((r) => { const j = jobs.find((x) => x.changedFiles.some((f) => String(f).replace(/\\/g, '/').startsWith(`${r.dir}/`))); return j ? { ...r, jobId: j.id, jobSummary: String(j.summary || '').replace(/\s+/g, ' ').slice(0, 300) } : r; }); }, openEvidence: async (rel) => { const abs = evidence.resolve(rel); if (!abs) return { error: 'not an evidence image' }; const err = await shell.openPath(abs); return err ? { error: err } : { ok: true }; }, getCortexMcp: cortexMcpForJob, getProjectPath: () => (session && session.allowedCwd()) || null, appInfo: () => ({ version: app.getVersion(), dataDir, isPackaged: app.isPackaged }), refreshUsage: async () => { await usageProbe.runOnce(); cachingSend('snapshot', readCodexUsage()); }, isAvailable: probe.isAvailable, workerProbeReason: probe.reasonFor, workerAccount: probe.accountFor, recheckWorkers: () => probe.recheck(), readMemory: (n) => inv.readMemory(n), installer, rescanInventory: () => inv.rescan(), session, projects, workers, ptyManager, send, freebuffModels: FREEBUFF_MODELS,
    groqKeys, groqSummary, groqSummaryStore, apiWorkerKeys, apiWorkerSettings, setApiWorkerEnabled, refreshConnectors: refreshConnectorDiagnostics,
    onApiWorkerConfigured: (id) => { void probeApiWorkerKey(id); },
    apiAuth, delegateJournal, tasks: taskStore, decisions, editorControl, cortexKey, openaiKey, haActions,
    allowedApproved: fileStore({ file: path.join(userData, 'allowed-approved.json') }),
    freshCortex: () => {
      const i = cortexEngine.info();
      if ((i.contextTokens || 0) <= 120000 || !String(i.engine).startsWith('claude') || i.jobs > 0) return false;
      cortexEngine.freshSession();
      void notify({ kind: 'info', message: `Started a fresh Cortex session for this run: the old context was ${Math.round(i.contextTokens / 1000)}k. plan.md and CORTEX.md carry over.` }).catch(() => {});
      return true;
    },
    debugTrace: cortexTrace,
    saveDebug: (on) => { const s = debugStore.get() || {}; debugStore.set({ ...s, transcript: on }); return cortexTrace.setEnabled(on); },
    openDebugLogs: () => shell.openPath(cortexTrace.info().dir),
    openDebugFile: () => shell.openPath(cortexTrace.info().file || cortexTrace.info().dir),
    debugBundle,
    saveDebugBundle: async () => {
      const r = await dialog.showSaveDialog(win, { title: 'Save debug bundle', defaultPath: `cortex-debug-${new Date().toISOString().slice(0, 10)}.txt`, filters: [{ name: 'Text', extensions: ['txt'] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      require('node:fs').writeFileSync(r.filePath, await debugBundle.build());
      return { path: r.filePath };
    },
    openExitLog: () => shell.openPath(exitDiagnostics.file),
    showOpenDialog: (opts) => dialog.showOpenDialog(win, opts),
    isTrustedSender: (e) => !!win && !win.isDestroyed() && e.sender === win.webContents && (!e.senderFrame || e.senderFrame === e.sender.mainFrame),
  });

  // claude-usage is a legacy fallback with no approved token reader. The
  // rendered Claude pane probe is the authoritative source; the collector must
  // not create a permanent no-data condition.
  const snapshots = startSnapshots({
    collectors: [
      claudeLogs(path.join(os.homedir(), '.claude', 'projects'), { cacheFile: path.join(app.getPath('userData'), 'claude-logs-cache.json') }),
      claudeUsage({}),
      antigravity(),
      freebuff(),
      freebuffBalance,
      codexUsage(),
      inv,
    ],
    send: cachingSend,
  });

  void ha.start(); void llm.start(); haRemote.start(); haEvents.start(); haActions.start(); haUsage.start(); haUsage.changed();

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Cortex', submenu: [{ role: 'quit' }] },
    { label: 'View', submenu: [
      { label: 'Wall Display', accelerator: 'Control+Shift+W', click: () => openWall() },
      { label: 'Close Wall Display', click: () => { wall.close({ reason: 'user' }); } },
    ] },
  ]));
  win = new BrowserWindow({
    frame: false,
    title: 'Cortex',
    icon: APP_ICON,
    // Below this the three columns collide (smallest render-audit size is 1166 x 1291 / 1366 x 768).
    minWidth: 1100, minHeight: 680,
    show: false,
    backgroundColor: '#0b0d12',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  const trusted = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents && (!e.senderFrame || e.senderFrame === e.sender.mainFrame);
  const attentionStore = createAttentionStore({ ackStore: fileStore({ file: path.join(app.getPath('userData'), 'attention-acks.json') }) });
  try { if (phoneAlerts) phoneAlerts.seed({ attention: attentionStore.snapshot().items }); } catch { /* best effort */ }
  attentionStore.subscribe((snapshot, wall) => { send('attention:update', snapshot); send('attention:wall-update', wall); try { if (phoneAlerts) phoneAlerts.attention(snapshot.items); } catch { /* best effort */ } });
  registerAttentionIpc({ ipcMain, store: attentionStore, isTrustedSender: trusted });
  ipcMain.handle('snapshot:list', (e) => (trusted(e) ? cache.list() : []));
  ipcMain.on('snapshot:list-sync', (e) => { e.returnValue = trusted(e) ? cache.list() : []; });
  registerWindowIpc({ ipcMain, getWin: () => win, isTrustedSender: trusted, screen });
  watchWindow(win, send);

  // A separate read-only presentation window. It owns no pty, runner, collector
  // or model session; the desktop stays exactly where the user left it.
  const wallConfig = createWallConfigStore({ file: path.join(dataDir, 'wall.json') });
  wallBridge = createWallStateBridge({
    getSession: () => (session && typeof session.current === 'function' ? session.current() : null),
    getEngine: () => (cortexEngine && typeof cortexEngine.info === 'function' ? cortexEngine.info() : null),
    getWorkers: () => workerView,
    getJobs: () => runner.list(),
    getDelegates: () => delegateJournal.list(),
    getTasks: () => taskState(),
    getSnapshots: () => cache.list(),
    getTelemetry: () => telemetry.snapshot(),
    getAttention: () => attentionStore.wallSnapshot(),
    getRun: () => runs.status(),
    getDecisions: () => { try { return decisions.list().open; } catch { return []; } },
    send: (payload) => wall?.sendState(payload),
  });
  wall = createWallController({
    BrowserWindow,
    screen,
    app,
    preload: path.join(__dirname, 'wall-preload.js'),
    pageFile: path.join(__dirname, '..', 'client', 'dist', 'wall.html'),
    devUrl: WALL_DEV_URL,
    configStore: wallConfig,
    onStatus: (state) => {
      if (!state.open) wallBridge?.detach();
      send('wall:status', state);
      try { if (tray) tray.setContextMenu(menu()); } catch { /* tray is going away */ }
    },
    onDisplays: (list) => send('win:displays', list),
    onReady: () => {
      wallBridge.attach();
      void refreshWorkersForWall();
      void readPlanForWall().catch(() => {});
    },
  });
  wall.registerDesktopIpc({ ipcMain, isTrustedSender: trusted });
  wall.registerWallIpc({ ipcMain, isTrustedSender: wall.isWallSender, hydrate: async () => wallBridge.hydrate() });
  void refreshWorkersForWall();
  screen.on('display-removed', (_event, id) => wall.handleDisplayRemoved(id));
  screen.on('display-added', () => wall.handleDisplayAdded());
  screen.on('display-metrics-changed', () => wall.handleDisplayMetricsChanged());
  const openWall = () => { void wall.open({ activate: true }); };
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (!input.control || !input.shift || String(input.key).toLowerCase() !== 'w') return;
    event.preventDefault();
    openWall();
  });
  const showLoadError = () => {
    if (loadErrorShown || !win || win.isDestroyed()) return;
    loadErrorShown = true;
    const file = path.join(__dirname, 'load-error.html');
    void win.loadFile(file)
      .then(() => { if (win && !win.isDestroyed()) win.show(); })
      .catch(() => { try { win.show(); } catch { /* window gone */ } });
  };
  const pageUrl = DEV ? DEV_URL : require('node:url').pathToFileURL(path.join(__dirname, '..', 'client', 'dist', 'workspace.html')).href;
  const allowed = (u) => (DEV ? new URL(u).origin === new URL(DEV_URL).origin : u.split(/[?#]/)[0] === pageUrl);
  const guard = (e, u) => { let ok = false; try { ok = allowed(u); } catch { /* bad url */ } if (!ok) e.preventDefault(); };
  // Links clicked in a terminal or chat open in the default browser; nothing opens inside the app (29 Nov).
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(String(url || ''))) void shell.openExternal(url).catch(() => {}); return { action: 'deny' }; });
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
  // Only the main window may use the microphone (push-to-talk), audio only; everything else stays refused.
  electronSession.defaultSession.setPermissionRequestHandler((w, p, cb, details) => cb(p === 'media' && !!win && w === win.webContents
    && Array.isArray(details && details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'audio')));
  win.webContents.on('did-finish-load', () => {
    if (!loadErrorShown) cache.replay(send);
    telemetry.sendCurrent();
    if (lastExit) send('cortex:exit', lastExit);
  });
  win.webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
    if (isMainFrame !== false) showLoadError();
  });
  win.webContents.on('console-message', (...args) => {
    const details = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : null;
    const message = details ? details.message : args[2];
    const sourceId = details ? details.sourceId : args[4];
    if (isAssetLoadFailure(message, sourceId)) showLoadError();
  });
  telemetry.start();
  if (DEV) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, '..', 'client', 'dist', 'workspace.html'));
  win.once('ready-to-show', () => {
    win.maximize(); win.show();
  }); // maximized to the work area keeps the taskbar visible
  win.on('close', (e) => {
    if (!quitting) { e.preventDefault(); win.hide(); }
  });

  const trayImage = nativeImage.createFromPath(APP_ICON);
  tray = new Tray(process.platform === 'win32' ? trayImage : trayImage.resize({ width: process.platform === 'darwin' ? 18 : 22 }));
  tray.setToolTip('Cortex');
  const loginArgs = [app.getAppPath()]; // electron.exe needs the app path to relaunch this app
  const menu = () => Menu.buildFromTemplate([
    { label: 'Show/Hide', click: () => toggleWindow(win) },
    { label: 'Wall Display', click: () => openWall() },
    { label: 'Close Wall Display', enabled: !!wall.status().open, click: () => { wall.close({ reason: 'user' }); } },
    {
      label: process.platform === 'darwin' ? 'Open at login' : 'Start with Windows', type: 'checkbox', visible: process.platform !== 'linux', // Electron has no login item on Linux
      checked: app.getLoginItemSettings({ args: loginArgs }).openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked, args: loginArgs }),
    },
    { label: 'Quit', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu());
  tray.on('click', () => toggleWindow(win));

  if (!registerHotkey(globalShortcut, HOTKEY, () => toggleWindow(win))) {
    try { tray.displayBalloon({ title: 'Cortex', content: `Hotkey ${HOTKEY} is taken by another app. Use the tray icon.` }); } catch { /* balloon is best-effort */ }
  }

  // Talk to Cortex from any app: starts or sends push-to-talk in the main window (it records there).
  try { globalShortcut.register('Control+Shift+Space', () => send('voice:toggle', null)); } catch { /* taken by another app: Ctrl+Space in the window still works */ }

  // A second launch cannot replace this process (it would kill running panes), so say so.
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--quit')) { app.quit(); return; } // restart.ps1: clean quit, so settings and panes shut down properly
    if (win) { win.show(); win.focus(); }
    try { tray?.displayBalloon({ title: 'Cortex is already running', content: 'To load a new version, choose Quit from this tray icon, then start it again.' }); } catch { /* balloons are Windows-only */ }
  });
  app.on('window-all-closed', () => { /* tray keeps the app alive */ });
  app.on('before-quit', (e) => {
    quitting = true;
    if (wall) wall.shutdown();
    globalShortcut.unregisterAll();
    clearInterval(contextTimer); clearInterval(watchdog); autopilot.stop(); cortexEngine.stop(); session.stop(); paneUsage.stop(); copilotCredits.stop(); usageProbe.stop(); groqUsageProbe.stop(); cli.stop(); updates.stop(); telemetry.stop();
    ha.stop(); netHealth.stop(); llm.stop(); haRemote.stop(); void phone.stop(); void haVoice.stop(); void haTools.stop(); if (haEvents) haEvents.stop(); if (haActions) haActions.stop(); haUsage.stop();
    runner.cancelAll();
    jobJournal.flush();
    if (cortexScreen) cortexScreen.dispose();
    ptyManager.closeAll();
    cortexTrace?.close();
    if (stopped) return;
    e.preventDefault();
    stopped = true;
    Promise.race([Promise.all([snapshots.stop().catch(() => {}), mcp ? mcp.stop().catch(() => {}) : null]), new Promise((res) => setTimeout(res, 1500))]).finally(() => { exitDiagnostics.markClean('app quit'); app.quit(); });
  });
  // logoff/shutdown must not be blocked by the hide-on-close handler
  win.on('focus', () => orb.setAppFocused(true));
  win.on('blur', () => orb.setAppFocused(false));
  for (const ev of ['minimize', 'restore', 'show', 'hide', 'moved', 'resized', 'maximize', 'unmaximize']) win.on(ev, () => orb.appChanged());
  win.on('session-end', () => { quitting = true; exitDiagnostics.markClean('Windows session end'); });

  // smoke-test hook: auto-quit after N ms
  const quitMs = Number(process.env.OVERLAY_SMOKE_QUIT_MS);
  if (quitMs > 0) setTimeout(() => app.quit(), quitMs);
}
