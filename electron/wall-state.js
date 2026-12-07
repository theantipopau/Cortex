'use strict';
const { API_WORKER_IDS } = require('./api-workers');

const MAX_JOBS = 120;
const MAX_DELEGATES = 60;
const MAX_TASKS = 40;
const MAX_TEXT = 24000;
const THROTTLE_MS = 40;
const USAGE_SOURCES = new Set([
  'claude-usage', 'claude-pane-usage', 'antigravity-usage', 'codex-usage',
  'copilot-usage', 'freebuff-usage', ...API_WORKER_IDS.map((id) => `${id}-usage`),
]);
const REFRESH_CHANNELS = new Set([
  'snapshot', 'jobs:update', 'delegates:update', 'tasks:update', 'cortex:engine', 'telemetry:update',
  'attention:update', 'attention:wall-update', 'cortex:notify', 'cortex:exit', 'decisions:update',
]);

const str = (value, max = 400) => (typeof value === 'string' ? value.slice(0, max) : '');
const clean = (value, max = 400) => str(value, max)
  .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
  .replace(/\b(sk-[A-Za-z0-9_-]{12,})/g, '[redacted]')
  .replace(/\b(?:api[_-]?key|access[_-]?token|authorization|secret)\s*[:=]\s*[^\s,;]+/gi, '[redacted]');
const num = (value) => (Number.isFinite(value) ? Number(value) : null);
const list = (value, max = 30) => (Array.isArray(value) ? value.filter((x) => typeof x === 'string').slice(0, max) : []);

function projectConnector(value) {
  if (!value || typeof value !== 'object') return null;
  const name = str(value.name, 80);
  if (!name) return null;
  return {
    name,
    power: str(value.power, 40) || null,
    status: str(value.status, 40) || 'unknown',
    ...(str(value.reason, 300) ? { reason: clean(value.reason, 300) } : {}),
  };
}

/** Explicit field allowlist: launch commands, arguments, env and credentials never leave main. */
function projectWorker(worker, { caps = {}, powers = [], apiOnly = false, authFailed = false } = {}) {
  if (!worker || typeof worker !== 'object') return null;
  const id = str(worker.id, 80);
  if (!id) return null;
  return {
    id,
    label: str(worker.label, 120) || id,
    enabled: worker.enabled === true,
    model: str(worker.model, 80) || null,
    strengths: list(worker.strengths, 8),
    powers: list(powers, 12),
    apiOnly: !!apiOnly,
    authFailed: !!authFailed,
    reason: clean(worker.reason, 300) || null,
    supportsUnreal: !!caps.supportsUnreal,
    unrealConnected: typeof caps.unrealConnected === 'boolean' ? caps.unrealConnected : null,
    supportsBlender: !!caps.supportsBlender,
    blenderConnected: typeof caps.blenderConnected === 'boolean' ? caps.blenderConnected : null,
    connectors: Array.isArray(caps.connectors) ? caps.connectors.map(projectConnector).filter(Boolean).slice(0, 8) : [],
  };
}

function projectJob(job) {
  if (!job || typeof job !== 'object') return null;
  const id = str(job.id, 100);
  const worker = str(job.worker, 100);
  if (!id || !worker || !Number.isFinite(job.startedAt)) return null;
  const usage = job.usage && typeof job.usage === 'object' ? {
    ...(num(job.usage.durationMs) !== null ? { durationMs: num(job.usage.durationMs) } : {}),
    ...(num(job.usage.inputTokens) !== null ? { inputTokens: num(job.usage.inputTokens) } : {}),
    ...(num(job.usage.outputTokens) !== null ? { outputTokens: num(job.usage.outputTokens) } : {}),
    ...(num(job.usage.costUsd) !== null ? { costUsd: num(job.usage.costUsd) } : {}),
    ...(num(job.usage.premiumRequests) !== null ? { premiumRequests: num(job.usage.premiumRequests) } : {}),
    ...(num(job.usage.totalNanoAiu) !== null ? { totalNanoAiu: num(job.usage.totalNanoAiu) } : {}),
  } : undefined;
  return {
    id,
    worker,
    task: clean(job.task, 320),
    mode: job.mode === 'edit' ? 'edit' : 'read',
    state: ['queued', 'running', 'done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled'].includes(job.state) ? job.state : 'error',
    startedAt: job.startedAt,
    ...(Number.isFinite(job.endedAt) ? { endedAt: job.endedAt } : {}),
    ...(str(job.model, 80) ? { model: str(job.model, 80) } : {}),
    ...(clean(job.reason, 500) ? { reason: clean(job.reason, 500) } : {}),
    ...(Array.isArray(job.powers) ? { powers: list(job.powers, 8) } : {}),
    ...(Array.isArray(job.files) ? { files: list(job.files, 30) } : {}),
    ...(Number.isFinite(job.cooldownStart) ? { cooldownStart: job.cooldownStart } : {}),
    ...(Number.isFinite(job.cooldownUntil) ? { cooldownUntil: job.cooldownUntil } : {}),
    ...(usage && Object.keys(usage).length ? { usage } : {}),
    lastLine: '',
    unrestricted: false,
  };
}

function projectDelegate(attempt) {
  if (!attempt || typeof attempt !== 'object') return null;
  const id = str(attempt.id, 80);
  if (!id) return null;
  return {
    id,
    at: num(attempt.at) ?? 0,
    worker: str(attempt.worker, 100) || null,
    mode: str(attempt.mode, 20) || null,
    model: str(attempt.model, 80) || null,
    chosenModel: str(attempt.chosenModel, 80) || null,
    requestedPowers: list(attempt.requestedPowers, 8),
    grantedPowers: list(attempt.grantedPowers, 8),
    files: list(attempt.files, 30),
    reason: clean(attempt.reason, 500) || null,
    accepted: attempt.accepted === true,
    rejectionReason: attempt.accepted ? null : clean(attempt.rejectionReason, 600) || null,
    jobId: str(attempt.jobId, 80) || null,
    taskLength: num(attempt.taskLength),
  };
}

/** Only usage-shaped snapshot fields; inventory and connector snapshots stay out. */
function projectSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !USAGE_SOURCES.has(snapshot.source) || !Number.isFinite(snapshot.at)) return null;
  const data = snapshot.data && typeof snapshot.data === 'object' ? snapshot.data : {};
  const windows = Array.isArray(data.windows) ? data.windows.filter(Boolean).slice(0, 12).map((window) => ({
    label: str(window.label, 80),
    ...(num(window.used) !== null ? { used: num(window.used) } : {}),
    ...(num(window.limit) !== null ? { limit: num(window.limit) } : {}),
    ...(num(window.percentUsed) !== null ? { percentUsed: num(window.percentUsed) } : {}),
    ...(typeof window.resetsAt === 'string' ? { resetsAt: str(window.resetsAt, 80) } : {}),
  })) : [];
  return {
    source: snapshot.source,
    health: str(snapshot.health, 30) || 'unknown',
    at: snapshot.at,
    data: {
      windows,
      ...(typeof data.keyOk === 'boolean' ? { keyOk: data.keyOk } : {}),
      ...(data.reason ? { reason: clean(data.reason, 400) } : {}),
      ...(data.status ? { status: str(data.status, 40) } : {}),
    },
  };
}

const metric = (value) => ({ value: num(value && value.value), reason: clean(value && value.reason, 400) || null });
const series = (value, max = 400) => (Array.isArray(value) ? value.slice(-max).map((x) => num(x)) : []);

function projectTelemetry(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Number.isFinite(snapshot.at)) return null;
  const system = snapshot.system && typeof snapshot.system === 'object' ? snapshot.system : {};
  const memory = system.memory && typeof system.memory === 'object' ? system.memory : {};
  const disk = system.disk && typeof system.disk === 'object' ? system.disk : {};
  const cortex = snapshot.cortex && typeof snapshot.cortex === 'object' ? snapshot.cortex : {};
  const gpu = snapshot.gpu && typeof snapshot.gpu === 'object' ? snapshot.gpu : {};
  const history = snapshot.history && typeof snapshot.history === 'object' ? snapshot.history : {};
  return {
    at: snapshot.at,
    intervalMs: num(snapshot.intervalMs),
    system: {
      cpu: metric(system.cpu),
      memory: {
        usedBytes: num(memory.usedBytes),
        totalBytes: num(memory.totalBytes),
        reason: clean(memory.reason, 400) || null,
      },
      disk: {
        freeBytes: num(disk.freeBytes),
        totalBytes: num(disk.totalBytes),
        drive: str(disk.drive, 20) || null,
        reason: clean(disk.reason, 400) || null,
      },
    },
    cortex: {
      mainCpu: metric(cortex.mainCpu),
      rendererCpu: metric(cortex.rendererCpu),
      treeRam: metric(cortex.treeRam),
      rendererRam: metric(cortex.rendererRam),
      childProcesses: metric(cortex.childProcesses),
      uptimeSec: metric(cortex.uptimeSec),
    },
    gpu: {
      adapter: str(gpu.adapter, 200) || null,
      vendor: str(gpu.vendor, 100) || null,
      driver: str(gpu.driver, 120) || null,
      hardwareAcceleration: typeof gpu.hardwareAcceleration === 'boolean' ? gpu.hardwareAcceleration : null,
      hardwareAccelerationReason: clean(gpu.hardwareAccelerationReason, 400) || null,
      utilization: metric(gpu.utilization),
      dedicatedUsed: metric(gpu.dedicatedUsed),
      dedicatedTotal: metric(gpu.dedicatedTotal),
      sharedUsed: metric(gpu.sharedUsed),
      health: str(gpu.health, 30) || 'unavailable',
      reason: clean(gpu.reason, 400) || null,
    },
    history: {
      intervalMs: num(history.intervalMs),
      maxSamples: num(history.maxSamples),
      at: Array.isArray(history.at) ? history.at.slice(-400).map((x) => num(x)) : [],
      cpu: series(history.cpu),
      ram: series(history.ram),
      gpu: series(history.gpu),
      vram: series(history.vram),
      diskFreePct: series(history.diskFreePct),
    },
  };
}

function projectTask(task) {
  if (!task || typeof task !== 'object' || task.archived) return null;
  const id = str(task.id, 40);
  const title = clean(task.title, 200);
  if (!id || !title) return null;
  return {
    id,
    title,
    status: ['ready', 'running', 'blocked', 'awaiting_review', 'completed'].includes(task.status) ? task.status : 'blocked',
    worker: str(task.worker, 100) || null,
    reason: clean(task.reason, 300),
    nextAction: clean(task.nextAction, 300),
    linkedJobCount: num(task.linkedJobCount) ?? 0,
  };
}

/** The wall gets task counts and reasons, never prompts, review evidence or actions. */
function projectTasks(source) {
  if (!source || typeof source !== 'object') return null;
  const all = Array.isArray(source.tasks) ? source.tasks.map(projectTask).filter(Boolean) : [];
  const counts = source.summary && typeof source.summary === 'object' ? source.summary : {};
  const withStatus = (status) => all.filter((task) => task.status === status);
  return {
    readOnly: true,
    counts: {
      ready: num(counts.ready) ?? withStatus('ready').length,
      running: num(counts.running) ?? withStatus('running').length,
      blocked: num(counts.blocked) ?? withStatus('blocked').length,
      awaiting_review: num(counts.awaiting_review) ?? withStatus('awaiting_review').length,
      completed: num(counts.completed) ?? withStatus('completed').length,
      total: num(counts.total) ?? all.length,
    },
    current: withStatus('running')[0] || withStatus('ready')[0] || null,
    active: withStatus('running').slice(0, 4),
    blocked: withStatus('blocked').slice(0, 4),
    awaitingReview: withStatus('awaiting_review').slice(0, 4),
    tasks: all.slice(0, MAX_TASKS),
  };
}

function projectAttention(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const items = Array.isArray(source.items) ? source.items.slice(0, 5).map((item) => ({
    id: str(item.id, 160),
    kind: str(item.kind, 40) || 'unknown',
    severity: ['critical', 'action', 'degraded', 'info'].includes(item.severity) ? item.severity : 'info',
    category: str(item.category, 40),
    title: clean(item.title, 200),
    detail: clean(item.detail, 600),
    sourceId: str(item.sourceId, 160),
    detectedAt: num(item.detectedAt) ?? 0,
    updatedAt: num(item.updatedAt) ?? 0,
  })).filter((item) => item.id && item.title) : [];
  const counts = source.counts && typeof source.counts === 'object' ? source.counts : {};
  return {
    revision: num(source.revision) ?? 0,
    generatedAt: num(source.generatedAt) ?? 0,
    readOnly: true,
    counts: {
      active: num(counts.active) ?? items.length,
      acknowledged: num(counts.acknowledged) ?? 0,
      resolved: num(counts.resolved) ?? 0,
    },
    items,
  };
}

function projectSession(current) {
  if (!current || typeof current !== 'object' || !current.project) return null;
  const project = current.project;
  return {
    project: { id: str(project.id, 100), name: str(project.name, 200) || 'Project' },
    panes: Array.isArray(current.panes) ? current.panes.slice(0, 40).map((pane) => ({
      paneId: str(pane.paneId, 100),
      workerId: str(pane.workerId, 100),
      label: str(pane.label, 120),
      kind: pane.kind === 'advisor' ? 'advisor' : 'worker',
      state: str(pane.state, 30) || undefined,
    })) : [],
  };
}

function projectEngine(info) {
  if (!info || typeof info !== 'object') return null;
  return {
    engine: str(info.engine, 40) || 'claude',
    auto: info.auto === true,
    suggest: str(info.suggest, 40) || null,
    startup: str(info.startup, 40) || 'idle',
    resting: info.resting === true,
    jobs: num(info.jobs) ?? 0,
    wakeQueued: num(info.wakeQueued) ?? 0,
    // Cortex's subagents: type and short description only.
    subagents: (Array.isArray(info.subagents) ? info.subagents : []).slice(0, 6).map((a) => ({ id: str(a.id, 40), type: str(a.type, 40), description: str(a.description, 120), finished: a.finished === true, at: num(a.at) ?? 0 })),
  };
}

function projectRun(run) {
  if (!run || typeof run !== 'object') return null;
  return {
    goal: clean(run.goal, 300),
    startedAt: num(run.startedAt) ?? 0,
    deadline: num(run.deadline) ?? 0,
    remainingMs: num(run.remainingMs) ?? 0,
  };
}

/**
 * The one revisioned bridge between existing main-process state and the wall.
 * It owns no collector, probe, pty or model session; every getter reads state
 * that the desktop already maintains.
 */
function createWallStateBridge({
  getSession = () => null,
  getEngine = () => null,
  getWorkers = () => [],
  getJobs = () => [],
  getDelegates = () => [],
  getTasks = () => null,
  getSnapshots = () => [],
  getTelemetry = () => null,
  getAttention = () => null,
  getRun = () => null,
  getDecisions = () => [],
  send = () => {},
  now = Date.now,
  schedule = (fn) => setTimeout(fn, THROTTLE_MS),
  cancel = (timer) => clearTimeout(timer),
} = {}) {
  let revision = 0;
  let attached = false;
  let timer = null;
  let plan = null;
  let workers = [];

  function build(nextRevision) {
    const attention = projectAttention(getAttention());
    const snapshots = {};
    for (const raw of getSnapshots() || []) {
      const snapshot = projectSnapshot(raw);
      if (snapshot) snapshots[snapshot.source] = snapshot;
    }
    const telemetry = projectTelemetry(getTelemetry());
    return {
      revision: nextRevision,
      generatedAt: now(),
      project: projectSession(getSession()),
      engine: projectEngine(getEngine()),
      workers: workers.map((worker) => ({ ...worker })),
      jobs: (getJobs() || []).map(projectJob).filter(Boolean).slice(-MAX_JOBS),
      delegates: (getDelegates() || []).map(projectDelegate).filter(Boolean).slice(-MAX_DELEGATES),
      snaps: snapshots,
      telemetry,
      plan: typeof plan === 'string' ? plan.slice(0, MAX_TEXT) : null,
      tasks: projectTasks(getTasks()),
      attention,
      run: projectRun(getRun()),
      // Read-only on the wall: count and questions, never the option buttons.
      decisions: (() => {
        const open = Array.isArray(getDecisions()) ? getDecisions() : [];
        return { open: open.length, items: open.slice(0, 3).map((d) => ({ id: String(d.id).slice(0, 12), question: String(d.question || '').slice(0, 300), blocking: !!d.blocking })) };
      })(),
      revisions: {
        state: nextRevision,
        attention: attention.revision,
        telemetryAt: telemetry ? telemetry.at : null,
      },
    };
  }

  function sendNow() {
    if (!attached) return null;
    const payload = build(++revision);
    try { send(payload); } catch { /* the window can disappear between checks */ }
    return payload;
  }

  function publish({ immediate = false } = {}) {
    if (!attached) return null;
    if (timer) {
      if (!immediate) return null;
      cancel(timer);
      timer = null;
    }
    if (immediate) return sendNow();
    timer = schedule(() => { timer = null; sendNow(); });
    if (timer && typeof timer.unref === 'function') timer.unref();
    return null;
  }

  return {
    attach() { attached = true; return sendNow(); },
    detach() { attached = false; if (timer) cancel(timer); timer = null; },
    publish,
    hydrate: () => build(revision),
    note(channel) { if (REFRESH_CHANNELS.has(channel)) publish(); },
    setPlan(value) { plan = typeof value === 'string' ? value : null; publish(); },
    setWorkers(value) { workers = Array.isArray(value) ? value.filter(Boolean) : []; publish(); },
    get attached() { return attached; },
    get revision() { return revision; },
  };
}

module.exports = {
  clean,
  MAX_JOBS,
  MAX_DELEGATES,
  THROTTLE_MS,
  projectConnector,
  projectWorker,
  projectJob,
  projectDelegate,
  projectTasks,
  projectSnapshot,
  projectTelemetry,
  projectAttention,
  projectSession,
  projectEngine,
  projectRun,
  createWallStateBridge,
};
