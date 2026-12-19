'use strict';
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const { workerPowers, validatePowers, allowedCommandsStatus, loadAllowedCommands, commandPaths, listProjectMcp, MCP_POWER_WORKERS } = require('./powers');
const { connectorCapabilities } = require('./connectors');
const { createRunTracker } = require('./run-tracker');
const { listSkills, readSkill, withSkill } = require('./skills');
const { FILE_RE } = require('./gemini-image');
const { defaultDiffStat } = require('./jobs');
const { validateRunEnv } = require('./command-runner');
const { FREEBUFF_MODELS, FREEBUFF_MODEL_GUIDE, FREEBUFF_MODEL_NOTES, COPILOT_MODELS, COPILOT_MODEL_GUIDE, COPILOT_TIERS, copilotTierRefusal, pickFreebuffModel, ANTIGRAVITY_MODELS, ANTIGRAVITY_DEFAULT_MODEL, ANTIGRAVITY_MODEL_GUIDE } = require('./job-adapters');
const { API_WORKER_IDS, apiWorker } = require('./api-workers');

const MAX_BODY = 1048576;
const MAX_RESULT = 65536;
const MAX_WAIT = 30000;
const MAX_WAIT_JOBS = 120000;
// "decision 7 (A88 reload), VFX and material routes, ... or reopening the editor": several choices in one notice.
const CHOICE_RE = /\bdecisions? \d+\b|\boptions?:|(?:,[^,]{2,80}){2,}\bor\b|(?:\bor\b[^.]{0,80}){2,}/i;
const TIME_UP = 'Autopilot time limit reached: wrap up, cancel or let running jobs finish, then end_run and notify done.';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
// workers that have a headless adapter in job-adapters.js
const ADAPTED = new Set(['claude-sonnet', 'claude-haiku', 'codex', 'antigravity', 'copilot', 'freebuff', 'local-llm', ...API_WORKER_IDS]);
const FINAL = new Set(['done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled']);

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const ok = (v) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: String(msg) }] });
// tool handlers never throw out: errors become MCP tool errors
const baseSafe = (fn) => async (args) => { try { return await fn(args); } catch (e) { return fail(e && e.message ? e.message : e); } };

/** Cortex accepts a task it verified. Critical warnings and tasks with no criteria stay for the user. */
function cortexAccept({ tasks, runs }, { taskId, note }) {
  const task = tasks.get(taskId);
  if (!task) throw new Error('unknown task');
  if (!task.acceptanceCriteria.length) throw new Error('task has no acceptance criteria: the user reviews it');
  const critical = task.warnings.filter((w) => w.severity === 'critical');
  if (critical.length) throw new Error(`task has critical warnings (${critical.map((w) => w.code).join(', ')}): the user reviews it`);
  // 20 of 47 finished jobs were never read before acceptance (10 Nov): read the latest result first.
  const latestDone = (task.jobs || []).filter((j) => j.state === 'done').slice(-1)[0];
  if (latestDone && !Number.isFinite(latestDone.resultReadAt) && !String(note).includes(latestDone.id)) {
    throw new Error(`read job_result for ${latestDone.id} first, or name that job id in the note with what you checked`);
  }
  return tasks.accept(taskId, { note: String(note).trim(), reviewer: runs.status() ? 'Cortex (autopilot)' : 'Cortex' });
}

// One short line per Freebuff model: list_workers runs before every delegate,
// so its size is paid on every Cortex call that follows.
const FREEBUFF_GUIDE_LINES = FREEBUFF_MODEL_GUIDE.map((m) => `${m.name}: ${m.cost} cost, edits ${m.edit}; ${(m.bestFor || []).slice(0, 2).join(', ')}${(m.defaultFor || []).length ? ` (default for ${m.defaultFor.join(' and ')})` : ''}`);

// Jobs per worker over the last 7 days, so Cortex sees its own routing: in the week to 28 Nov
// Freebuff took 27 of 50 jobs while groq, zai and codex took none although available.
const LOAD_WINDOW_MS = 7 * 24 * 3600 * 1000;
// 3.1.6 token trim: list_workers runs every wake, and the full rows (model guides, powers,
// connectors) were most of its size. The short row keeps what routing needs; detail true has the rest.
function shortRow(r, quota) {
  return {
    id: r.id, label: r.label, available: r.available, status: r.status,
    ...(r.reason ? { reason: r.reason } : {}), ...(r.coolingUntil ? { coolingUntil: r.coolingUntil } : {}),
    editCapable: r.editCapable, ...(r.models ? { models: r.models } : {}), ...(r.defaultModel ? { defaultModel: r.defaultModel } : {}),
    ...(quota && Number.isFinite(quota.usedPct) ? { quotaPct: Math.round(quota.usedPct) } : {}),
    ...(quota && Number.isFinite(quota.leftHours) ? { hoursLeft: quota.leftHours } : {}),
    ...(r.degraded ? { degraded: true } : {}), ...(r.underused ? { underused: true } : {}),
    // 3.1.6 merge: trains stays in the short form; the prompt keeps private data off those workers.
    ...(r.trains ? { trains: true } : {}),
    ...(r.supportsUnreal ? { editorBusy: r.editorBusy } : {}),
    recentJobs: r.recentJobs,
  };
}

function workerLoad(jobs, now = Date.now()) {
  const counts = {};
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (j && typeof j.worker === 'string' && Number.isFinite(j.startedAt) && now - j.startedAt <= LOAD_WINDOW_MS) counts[j.worker] = (counts[j.worker] || 0) + 1;
  }
  return counts;
}

// Available workers with no recent jobs while Freebuff holds at least half of 6 or more.
function markUnderused(rows, load) {
  const total = Object.values(load).reduce((a, b) => a + b, 0);
  if (total < 6 || (load.freebuff || 0) * 2 < total) return rows;
  return rows.map((r) => (r.available && r.id !== 'freebuff' && !r.isCortex && !(load[r.id] > 0) ? { ...r, underused: true } : r));
}

async function startCortexMcp({
  runner, workers, configPath, host = '127.0.0.1',
  capture = null, gemini = null, notify = null, getProjectPath = () => null, runs = createRunTracker(),
  isAvailable = () => true, diffStat = defaultDiffStat, getQuota = () => ({}),
  getActiveEngine = () => 'claude', summarize = null, getAuthFailure = () => null,
  getCortexMcp = () => null, connectorStatus = connectorCapabilities,
  probeReason = () => '', onAvailability = null, delegateJournal = null, tasks = null, decisions = null, editor = null, commands = null, showCard = null, claudeHome = undefined,
  log = console.warn,
}) {
  const { workerAvailability } = await import('../shared/worker-state.mjs');
  // every tool response carries the time-limit note once the autopilot budget is spent
  const safe = (fn) => async (args) => {
    const r = await baseSafe(fn)(args);
    const st = runs.status();
    if (st && st.remainingMs <= 0) r.content.push({ type: 'text', text: TIME_UP });
    return r;
  };
  let lastAvailability = '';
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha(token);
  const waiters = new Set(); // pending long-polls, released on stop()

  const cooling = (id) => (runner.coolingUntil ? runner.coolingUntil(id) : 0);
  const editorBusy = () => !!(runner.editorBusy && runner.editorBusy());
  const quotaNow = () => { try { const q = getQuota(); return q && typeof q === 'object' ? q : {}; } catch { return {}; } };
  const authFailure = (id) => { try { return getAuthFailure(id) || null; } catch { return null; } };
  const cortexMcpNow = () => { try { return getCortexMcp(); } catch { return null; } };
  const projectPath = () => { try { return getProjectPath(); } catch { return null; } };
  const getJob = (id) => {
    const j = runner.get(id);
    if (!j) throw new Error('unknown job');
    return j;
  };

  function build(res) {
    const s = new McpServer({ name: 'cortex', version: '1.0.0' });
    s.registerTool('list_workers', {
      description: 'List workers. Short by default: available, status, reason, coolingUntil, whether each can edit files, models and defaultModel, quotaPct or hoursLeft, degraded, editorBusy (Unreal-capable rows; an unreal job holds the editor: do not drive it yourself), recentJobs (jobs in the last 7 days) and underused (available but idle while Freebuff holds most jobs: prefer it for reads and reviews). detail true adds powers, the full quota reading, active Cortex engine, model guides, connector capabilities and live connector status (including editor offline), and allowed commands.',
      inputSchema: { detail: z.boolean().optional() },
    }, safe(async ({ detail } = {}) => {
      const q = quotaNow();
      const activeEngine = getActiveEngine();
      const mcp = cortexMcpNow();
      const load = workerLoad(typeof runner.list === 'function' ? runner.list() : []);
      const rows = markUnderused(await Promise.all(workers.filter((w) => w.id !== 'cortex').map(async (w) => {
        const api = apiWorker(w.id);
        const failed = authFailure(w.id);
        const state = workerAvailability({
          id: w.id, enabled: w.enabled !== false, connected: isAvailable(w.id), adapted: ADAPTED.has(w.id),
          coolingUntil: cooling(w.id), quota: q[w.id] || null, activeEngine, authFailed: !!failed, authReason: failed && failed.reason,
          probeReason: probeReason(w.id),
        });
        const caps = await connectorStatus(w.id, { cwd: projectPath(), cortexMcp: mcp });
        return {
        id: w.id, label: state.isCortex ? `${w.label} (cortex, active engine)` : w.label, strengths: w.strengths || [],
        available: state.available, isCortex: state.isCortex, status: state.status, activeEngine,
        authFailed: state.authFailed, ...(state.reason ? { reason: state.reason } : {}),
        ...(cooling(w.id) ? { coolingUntil: new Date(cooling(w.id)).toISOString() } : {}),
        ...(q[w.id] ? { quota: q[w.id], ...(q[w.id].resetsAt ? { reset: q[w.id].resetsAt } : {}) } : {}),
        editCapable: w.id !== 'antigravity' && !(api && api.readOnly),
        readOnly: w.id === 'antigravity' || !!(api && api.readOnly),
        ...(api && api.trains ? { trains: true } : {}),
        powers: MCP_POWER_WORKERS.includes(w.id) ? workerPowers(w.id).concat(listProjectMcp(getProjectPath()).map((n) => `mcp:${n}`)) : workerPowers(w.id), editorBusy: editorBusy(),
        supportsUnreal: !!caps.supportsUnreal, unrealConnected: caps.unrealConnected ?? null,
        connectors: Array.isArray(caps.connectors) ? caps.connectors : [],
        ...(w.id === 'freebuff' ? { connectorPolicy: 'requested powers only' } : {}),
        ...(() => { const health = typeof runner.workerHealth === 'function' ? runner.workerHealth(w.id) : null; return health && health.degraded ? { degraded: true, degradedReason: health.reason, consecutiveNoOutput: health.count } : {}; })(),
        ...(() => {
          const ap = workerPowers(w.id);
          if (!ap.includes('shell')) return {};
          const allowed = allowedCommandsStatus(getProjectPath());
          return { allowedCommands: allowed.commands, ...(allowed.hint ? { shellLimit: allowed.hint } : {}) };
        })(),
        ...(w.id === 'freebuff' ? { unrestricted: true, models: FREEBUFF_MODELS, defaultModel: 'DeepSeek V4.1 Flash', modelGuide: FREEBUFF_GUIDE_LINES, modelNotes: FREEBUFF_MODEL_NOTES, maxParallel: 3 } : {}),
        ...(w.id === 'copilot' ? { models: Object.values(COPILOT_TIERS).flat(), defaultModel: 'auto', modelGuide: COPILOT_MODEL_GUIDE } : {}),
        ...(api ? { models: api.models, defaultModel: api.defaultModel } : {}),
        ...(w.id === 'codex' ? { sandboxed: true } : {}),
        ...(w.id === 'antigravity' ? { models: ANTIGRAVITY_MODELS, defaultModel: ANTIGRAVITY_DEFAULT_MODEL, modelGuide: ANTIGRAVITY_MODEL_GUIDE } : {}),
        recentJobs: load[w.id] || 0,
        };
      })), load);
      const summary = rows.map(({ id, available, reason }) => ({ id, available, ...(reason ? { reason } : {}) }));
      const key = JSON.stringify(summary);
      if (key !== lastAvailability) { lastAvailability = key; try { if (onAvailability) onAvailability(rows); } catch { /* trace is best effort */ } }
      return ok(detail ? rows : rows.map((r) => shortRow(r, q[r.id])));
    }));
    s.registerTool('list_skills', {
      description: 'Installed skills (playbooks): personal, from plugins (plugin:skill), from other tools (Codex, Copilot, ~/.agents) and the project. Pass search (words, any of which may match a name or description) to get a short list. Pass skill: <name> on delegate to give any worker, not only Claude ones, that playbook.',
      inputSchema: { search: z.string().max(200).optional() },
    }, safe(({ search } = {}) => ok(listSkills({ projectPath: getProjectPath(), claudeHome, search }))));
    s.registerTool('delegate', {
      description: 'Start a background job on a worker. Returns a jobId; poll with job_status, then read job_result. files scopes an edit job to project-relative paths (a trailing / means a directory): scoped edit jobs with disjoint scopes run in parallel (max 2). model: freebuff display name, copilot auto, an antigravity model, or an API worker model id from list_workers. Up to 3 Freebuff jobs run in parallel (read, or edits with disjoint scopes). retryOf re-runs a failed job with its summary, error and git diff --stat added (max 3 attempts). taskId links this job to an existing task; a retry inherits the task and a blocked task refuses the delegation.',
      // Optional fields keep malformed calls inside this handler so every attempt,
      // including one that omitted worker, can reach the delegate journal.
      inputSchema: {
        worker: z.string().optional(), task: z.string().optional(), mode: z.string().optional(),
        powers: z.array(z.string()).optional().describe('optional: blender, unreal, shell, capture, image, or mcp:<server> (a project .mcp.json server, Claude workers only); see list_workers for what each worker accepts'),
        files: z.array(z.string()).optional().describe('optional edit scope: project-relative paths, trailing / for a directory. For zai and groq read jobs, the files whose diff or text the app attaches (single files)'),
        retryOf: z.string().optional().describe('jobId of the failed attempt this job retries'),
        model: z.string().optional().describe('optional: freebuff display name, copilot auto, an antigravity model, or an API worker model id from list_workers'),
        reason: z.string().optional().describe('optional short routing reason, 12 words or fewer'),
        taskId: z.string().optional().describe('optional task id from task_create or task_list'),
        skill: z.string().max(140).optional().describe('optional: a skill name from list_skills; its instructions go into the task, for any worker'),
        map: z.string().max(220).optional().describe('optional, unreal jobs: map package path such as /Game/Maps/L_Testland_01; the app opens or restarts the editor on it'),
      },
    }, safe(async (args = {}) => {
      const { worker, mode, powers, files, retryOf, model, reason, taskId, map, skill } = args;
      let { task } = args;
      let linkedTaskId = taskId;
      const attempt = {
        worker: typeof worker === 'string' ? worker : null,
        mode: typeof mode === 'string' ? mode : null,
        model: typeof model === 'string' ? model : null,
        requestedPowers: Array.isArray(powers) ? powers.filter((p) => typeof p === 'string') : [],
        grantedPowers: [], files: Array.isArray(files) ? files.filter((f) => typeof f === 'string') : [],
        reason: typeof reason === 'string' ? reason : null,
        taskId: typeof taskId === 'string' ? taskId : null,
        taskLength: typeof task === 'string' ? task.length : 0,
        accepted: false, rejectionReason: null, jobId: null,
      };
      const reject = (msg) => {
        attempt.rejectionReason = msg;
        if (delegateJournal) delegateJournal.record(attempt);
        throw new Error(msg);
      };
      if (typeof worker !== 'string' || !worker) reject('worker is required');
      if (typeof task !== 'string' || !task.trim() || task.length > 20000) reject('task must be 1 to 20000 characters');
      if (mode !== 'read' && mode !== 'edit') reject('mode must be read or edit');
      if (powers !== undefined && (!Array.isArray(powers) || powers.length > 8 || powers.some((p) => typeof p !== 'string'))) reject('powers must be a list of at most 8 names');
      if (files !== undefined && (!Array.isArray(files) || files.length < 1 || files.length > 50 || files.some((f) => typeof f !== 'string' || !f || f.length > 300))) reject('files must be a non-empty list of project-relative paths');
      if (retryOf !== undefined && typeof retryOf !== 'string') reject('retryOf must be a job id');
      if (model !== undefined && (typeof model !== 'string' || model.length > 80)) reject('model must be a name of at most 80 characters');
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 200)) reject('reason must be at most 200 characters');
      if (taskId !== undefined && (typeof taskId !== 'string' || !/^tsk_[a-f0-9]{12}$/.test(taskId))) reject('taskId must be a task id from task_list');
      const api = apiWorker(worker);
      const failedAuth = authFailure(worker);
      if (failedAuth) reject(`${worker}: ${failedAuth.reason || 'auth failed: replace key'}`);
      if (mode === 'edit' && (worker === 'antigravity' || (api && api.readOnly))) reject(`${worker} is read-only: use mode read, or pick another worker for edits`);
      if (model && !['freebuff', 'copilot', 'antigravity'].includes(worker) && !api) reject('model is only supported for freebuff, copilot, antigravity or an API worker');
      if (worker === 'antigravity' && model && !ANTIGRAVITY_MODELS.includes(model)) reject('unknown antigravity model: use one from list_workers');
      if (worker === 'copilot' && model && !COPILOT_MODELS.includes(model)) reject('unknown copilot model: use one from list_workers');
      if (worker === 'copilot') {
        const cp = (getQuota() || {}).copilot || {};
        const why = copilotTierRefusal(model || 'auto', cp.usedPct);
        if (why) reject(why);
        if (cp.usedPct >= 85 && mode !== 'read') reject(`Copilot credits are ${Math.round(cp.usedPct)}% used: read jobs only`);
      }
      if (api && model && !api.models.includes(model)) reject(`unknown ${api.label} model: ${model}`);
      if (skill !== undefined) {
        const body = readSkill(skill, { projectPath: getProjectPath(), claudeHome });
        if (!body) reject(`unknown skill "${String(skill).slice(0, 80)}": see list_skills`);
        task = withSkill(skill, body, task);
        attempt.skill = skill;
      }
      try {
        let ps = validatePowers(worker, powers);
        // Freebuff runs commands itself, so shell is only a promise. Doc jobs asked
        // for it without naming any allowed command: drop it rather than grant it.
        let shellDropped = false;
        if (worker === 'freebuff' && ps.includes('shell')) {
          let names = [];
          try { const cmds = loadAllowedCommands(getProjectPath()); names = [...commandPaths(cmds), ...cmds.map((c) => String(c).split(/\s+/)[0])]; } catch { /* no allow-list */ }
          const slash = (v) => String(v).replace(/\\/g, '/').toLowerCase();
          const text = slash(task);
          if (names.length && !names.some((n) => n && text.includes(slash(n)))) { ps = ps.filter((p) => p !== 'shell'); shellDropped = true; }
        }
        if (retryOf) {
          const prev = getJob(retryOf);
          if (prev.taskId) {
            if (linkedTaskId && linkedTaskId !== prev.taskId) reject('retry must keep the same taskId');
            linkedTaskId = prev.taskId;
          }
          const stat = await diffStat(getProjectPath());
          task = `${task}\n\nRETRY of job ${retryOf} (attempt ${(prev.attempt || 1) + 1} of 3). Previous summary: ${prev.summary || '(none)'}\nPrevious error: ${prev.error || '(none)'}\ngit diff --stat now:\n${stat || '(no changes)'}`;
        }
        if (linkedTaskId) {
          if (!tasks) reject('task tools are not available');
          const check = tasks.validateDelegation(linkedTaskId);
          if (!check.ok) reject(check.error);
        }
        const chosenModel = worker === 'freebuff' ? pickFreebuffModel({ task, mode, model }) : worker === 'copilot' ? (model || 'auto') : worker === 'antigravity' ? (model || ANTIGRAVITY_DEFAULT_MODEL) : api ? model : undefined;
        const job = runner.start({ worker, task, mode, ...(powers !== undefined ? { powers: ps } : {}), ...(files ? { files } : {}), ...(typeof map === 'string' ? { map } : {}), ...(chosenModel ? { model: chosenModel } : {}), ...(reason ? { reason } : {}), ...(retryOf ? { retryOf } : {}), ...(linkedTaskId ? { taskId: linkedTaskId } : {}) });
        Object.assign(attempt, {
          accepted: true, jobId: job.id, mode: job.mode, model: model || job.model || null, chosenModel: job.model || null,
          grantedPowers: Array.isArray(job.powers) ? job.powers : [], files: Array.isArray(job.files) ? job.files : [],
          reason: typeof reason === 'string' ? reason : null, taskId: linkedTaskId || null,
        });
        if (delegateJournal) delegateJournal.record(attempt);
        return ok({ jobId: job.id, state: job.state, ...(chosenModel ? { model: chosenModel } : {}), ...(shellDropped ? { note: 'shell was dropped: the task names no command from .cortex/allowed-commands.json' } : {}) });
      } catch (e) {
        attempt.rejectionReason = e && e.message ? String(e.message) : String(e);
        if (delegateJournal) delegateJournal.record(attempt);
        // Three failed attempts need the user: show it in Your input, not only in Cortex's tool error.
        if (decisions && /retry limit reached/.test(attempt.rejectionReason)) {
          try { decisions.ask({ question: `${worker} failed the same work 3 times (${String(task).replace(/\s+/g, ' ').slice(0, 120)}). What next?`, kind: 'blocker', options: [{ label: 'Seen, Cortex re-plans' }] }); } catch { /* no project */ }
        }
        throw e;
      }
    }));
    s.registerTool('job_status', {
      description: 'Job state. With waitMs, waits up to that long for the state to change.',
      inputSchema: { jobId: z.string(), waitMs: z.number().int().min(0).max(MAX_WAIT).default(0) },
    }, safe(async ({ jobId, waitMs }) => {
      const job = getJob(jobId);
      if (waitMs > 0 && !FINAL.has(job.state)) {
        const start = job.state;
        await new Promise((resolve) => {
          let off; let timer;
          const w = () => { clearTimeout(timer); if (off) off(); waiters.delete(w); resolve(); };
          waiters.add(w);
          res.on('close', w); // client went away: stop waiting
          timer = setTimeout(w, waitMs);
          off = runner.onUpdate((j) => { if (j.id === jobId && j.state !== start) w(); });
        });
      }
      return ok({ state: job.state, lastLine: job.lastLine || '', elapsedMs: Date.now() - job.startedAt, editorBusy: editorBusy() });
    }));
    s.registerTool('job_result', { description: 'Short result of a job: summary and the parsed cortex-result report, changedFiles, outOfScope (files changed outside the delegated scope: treat as a failed review), usage and flags. full: true adds the full text (capped at 64 KB).', inputSchema: { jobId: z.string(), full: z.boolean().optional() } }, safe(async ({ jobId, full: wantFull }) => {
      const j = getJob(jobId);
      if (j.result && !Number.isFinite(j.resultReadAt)) {
        if (typeof runner.markRead === 'function') runner.markRead(jobId);
        else j.resultReadAt = Date.now();
      }
      const full = j.result || '';
      const summary = !wantFull && typeof summarize === 'function'
        ? await Promise.resolve(summarize(j)).catch(() => j.summary || '')
        : (j.summary || '');
      const out = {
        state: j.state, summary: summary || '', ...(j.model ? { model: j.model } : {}), ...(j.report ? { report: j.report } : {}),
        ...(wantFull ? { result: full.slice(0, MAX_RESULT) } : {}), changedFiles: j.changedFiles || [],
        ...(j.outOfScope ? { outOfScope: j.outOfScope } : {}), ...(j.usage ? { usage: j.usage } : {}),
        ...(j.diagnostics ? { diagnostics: j.diagnostics } : {}),
        ...(j.usageStatus ? { usageStatus: j.usageStatus } : {}),
        changedFilesError: !!j.changedFilesError, unrestricted: !!j.unrestricted,
        sandboxed: !!j.sandboxed,
      };
      if (wantFull && full.length > MAX_RESULT) out.note = `result truncated to ${MAX_RESULT} characters of ${full.length}`;
      if (j.error) out.error = j.error;
      return ok(out);
    }));
    s.registerTool('cancel_job', { description: 'Cancel a queued or running job.', inputSchema: { jobId: z.string() } }, safe(({ jobId }) => {
      getJob(jobId);
      runner.cancel(jobId);
      return ok({ jobId, cancelled: true });
    }));
    s.registerTool('wait_jobs', {
      description: 'Wait up to waitMs (max 120000) for the first state change among several jobs; returns every listed job state and which ids changed.',
      inputSchema: { jobIds: z.array(z.string()).min(1).max(10), waitMs: z.number().int().min(0).default(30000) },
    }, safe(async ({ jobIds, waitMs }) => {
      const ids = [...new Set(jobIds)];
      const jobs = ids.map(getJob);
      const start = new Map(jobs.map((j) => [j.id, j.state]));
      const states = () => jobs.map((j) => ({ jobId: j.id, state: j.state, lastLine: j.lastLine || '' }));
      const live = jobs.filter((j) => !FINAL.has(j.state));
      const ms = Math.min(waitMs, MAX_WAIT_JOBS);
      if (ms > 0 && live.length) {
        await new Promise((resolve) => {
          let off; let timer;
          const w = () => { clearTimeout(timer); if (off) off(); waiters.delete(w); resolve(); };
          waiters.add(w);
          res.on('close', w);
          timer = setTimeout(w, ms);
          off = runner.onUpdate((j) => { if (start.has(j.id) && j.state !== start.get(j.id)) w(); });
        });
      }
      return ok({ changed: jobs.filter((j) => j.state !== start.get(j.id)).map((j) => j.id), jobs: states(), editorBusy: editorBusy() });
    }));
    s.registerTool('job_output', {
      description: 'Tail of a job output stream (for reviewing; job_result is the short answer).',
      inputSchema: { jobId: z.string(), tailChars: z.number().int().min(1).max(20000).default(4000) },
    }, safe(({ jobId, tailChars }) => {
      const j = getJob(jobId);
      return ok({ state: j.state, output: (j.output || '').slice(-tailChars) });
    }));
    s.registerTool('capture_screenshot', {
      description: 'Save a screenshot of the screen or of a window (title substring) under .cortex/captures; returns the path to read.',
      inputSchema: { target: z.enum(['screen', 'window']), windowTitle: z.string().min(1).max(200).optional() },
    }, safe(async ({ target, windowTitle }) => {
      if (!capture) throw new Error('screenshots are not available');
      return ok(await capture.capture({ target, windowTitle }));
    }));
    s.registerTool('generate_image', {
      description: 'Generate an image with Gemini and save it under .cortex/images (daily cap applies); returns the path.',
      inputSchema: { prompt: z.string().min(1).max(4000), fileName: z.string().regex(FILE_RE) },
    }, safe(async ({ prompt, fileName }) => {
      if (!gemini) throw new Error('image generation is not available');
      return ok(await gemini.generateToFile(getProjectPath(), prompt, fileName));
    }));
    s.registerTool('notify', {
      description: 'Tell the user: kind paused (needs them), done (finished) or info. Shows a toast, a Windows notification and a phone push when set up.',
      inputSchema: { kind: z.enum(['paused', 'done', 'info']), message: z.string().min(1).max(300) },
    }, safe(async ({ kind, message }) => {
      if (!notify) throw new Error('notifications are not available');
      // A paused notice that lists choices for the user must be decision cards: prose never reaches Your input (2.8.3 log, 10 Nov).
      if (kind === 'paused' && decisions && CHOICE_RE.test(message) && !decisions.list().open.length) {
        throw new Error('This lists choices for the user. Create each one with ask_decision (kind choice with 2 to 4 options and a recommendation, or kind blocker for a step only the user can take), then notify.');
      }
      await notify({ kind, message });
      return ok({ notified: true });
    }));
    s.registerTool('start_run', {
      description: 'Ask the user to start an autopilot run (2 hour budget): it shows a card, and the run starts only if they choose Start run. Call it only when the user asks for an Autopilot run, never because they said "keep going". Write the checklist to .cortex/plan.md yourself.',
      inputSchema: { goal: z.string().min(1).max(500) },
    }, safe(async ({ goal }) => {
      const active = runs.status(); // the Start button may have begun this run; never reset its clock
      if (active) return ok({ alreadyRunning: true, deadline: active.deadline });
      if (!decisions) return ok(runs.start(goal));
      // 1 Dec: Cortex started two 2-hour runs on its own after "keep going". Only the user starts one;
      // a standing "autopilot" rule lets them opt back in.
      const g = String(goal).trim().slice(0, 500);
      const open = decisions.list().open.find((d) => d.app && d.app.handler === 'autopilot-start');
      if (open) return ok({ asked: open.id, started: false, note: 'A start card is already waiting for the user.' });
      const d = decisions.ask({
        question: `Start a 2-hour Autopilot run? Goal: ${g}`.slice(0, 300),
        options: [{ label: 'Start run' }, { label: 'Not now' }], recommended: 1, tag: 'autopilot',
        app: { handler: 'autopilot-start', goal: g },
      });
      const now = runs.status();
      if (now) return ok({ started: true, deadline: now.deadline, rule: d.tag });
      if (d.state === 'answered') return ok({ started: false, answered: d.answer.label });
      if (notify) await notify({ kind: 'info', message: `Decision ${d.id}: ${d.question}`.slice(0, 300), decision: d });
      return ok({ asked: d.id, started: false, note: 'The run starts only if the user chooses Start run; a [decision] line follows. Keep working normally meanwhile.' });
    }));
    s.registerTool('end_run', {
      description: 'End the autopilot run with a short summary.',
      inputSchema: { summary: z.string().min(1).max(2000) },
    }, safe(() => ok({ ended: !!runs.end() })));
    s.registerTool('task_create', {
      description: 'Create a task for a multi-step outcome or work with explicit acceptance criteria. Does not start a worker. Use taskId on delegate to link jobs. Do not create a task for greetings, lookups or trivial answers.',
      inputSchema: {
        title: z.string().min(1).max(200),
        description: z.string().max(4000).optional(),
        acceptanceCriteria: z.array(z.string().min(1).max(500)).max(20).optional(),
        dependencyIds: z.array(z.string()).max(20).optional(),
        planStep: z.string().max(200).optional().describe('optional matching step text from .cortex/plan.md'),
      },
    }, safe((args) => {
      if (!tasks) throw new Error('task tools are not available');
      return ok(tasks.create(args));
    }));
    s.registerTool('task_list', {
      description: 'List project tasks with derived status, blockers and review state. Archived tasks are excluded by default.',
      inputSchema: {
        status: z.enum(['ready', 'running', 'blocked', 'awaiting_review', 'completed']).optional(),
        includeArchived: z.boolean().optional(),
      },
    }, safe(({ status, includeArchived }) => {
      if (!tasks) throw new Error('task tools are not available');
      return ok({ summary: tasks.summary(), tasks: tasks.list({ ...(status ? { status } : {}), includeArchived: includeArchived === true }) });
    }));
    s.registerTool('task_get', {
      description: 'Read one task, its dependencies, linked job attempts, warnings and review evidence.',
      inputSchema: { taskId: z.string() },
    }, safe(({ taskId }) => {
      if (!tasks) throw new Error('task tools are not available');
      const task = tasks.get(taskId);
      if (!task) throw new Error('unknown task');
      return ok(task);
    }));
    s.registerTool('task_accept', {
      description: 'Accept a task whose every acceptance criterion you checked against output you read (validators, tests, git diff, job result). Refused with a job running, with a critical warning (failed job, no output, failed validator, out-of-scope change, policy violation, worker reported blocked), or with no acceptance criteria. In note, record what you checked and why any non-critical warning is acceptable.',
      inputSchema: { taskId: z.string(), note: z.string().min(20).max(2000) },
    }, safe(({ taskId, note }) => {
      if (!tasks) throw new Error('task tools are not available');
      return ok(cortexAccept({ tasks, runs }, { taskId, note }));
    }));
    s.registerTool('ask_decision', {
      description: 'Ask the user for a decision you cannot make yourself. It appears as a numbered card (D-n) with one button per option, so write 2 to 4 short options and mark the one you recommend. kind blocker is for a step only the user can take (raise a budget, reopen an editor): give one option such as "Done, continue". blocking true pauses the run; false lets you keep working on other things. The answer arrives as a [decision] message. Use this instead of asking in chat.',
      inputSchema: {
        question: z.string().min(5).max(300),
        context: z.string().max(1200).optional(),
        options: z.array(z.object({ label: z.string().min(1).max(80), detail: z.string().max(300).optional() })).min(1).max(4),
        recommended: z.number().int().min(1).max(4).optional(),
        blocking: z.boolean().optional(),
        kind: z.enum(['choice', 'blocker']).optional(),
        tag: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/).optional(),
      },
    }, safe(async ({ question, context, options, recommended, blocking, kind, tag }) => {
      if (!decisions) throw new Error('decisions are not available');
      const d = decisions.ask({ question, context, options, recommended: recommended ?? null, blocking: !!blocking, kind: kind || 'choice', tag: tag || null });
      if (d.state === 'answered') return ok({ id: d.id, answered: d.answer.label, rule: d.tag });
      if (notify) await notify({ kind: d.blocking ? 'paused' : 'info', message: `Decision ${d.id}: ${d.question}`.slice(0, 300), decision: d });
      return ok({ id: d.id, blocking: d.blocking });
    }));
    // Editors: the app opens and closes Unreal and Blender; Cortex never launches them from its own shell.
    const editorTool = (fn) => safe(async (args) => {
      if (!editor) throw new Error('editor control is not available');
      if (!editor.enabled()) throw new Error('Opening and closing editors is off: ask the user to turn on Settings, Editors, or ask them to open it (ask_decision kind blocker).');
      return ok(await fn(args));
    });
    const kindArg = { kind: z.enum(['unreal', 'blender']) };
    if (editor) {
    s.registerTool('editor_status', { description: 'Is Unreal Editor or Blender running, is its MCP reachable, did Cortex open it, is an editor job running. Works with editor control off too.', inputSchema: kindArg },
      safe(async ({ kind }) => { if (!editor) throw new Error('editor control is not available'); return ok(await editor.status(kind)); }));
    s.registerTool('editor_open', { description: 'Open Unreal Editor (with the project) or Blender and wait until it is ready (up to 4 minutes). Not needed before delegating an editor job: the app opens the editor itself. With editor control off, this asks the user once (a card that can turn it on) instead of opening: wait for the [decision] and [editor] lines.', inputSchema: { ...kindArg, file: z.string().max(260).optional() } },
      safe(async ({ kind, file }) => {
        if (!editor) throw new Error('editor control is not available');
        if (editor.enabled()) return ok(await editor.open(kind, { file: file || null }));
        // 12 Nov: with control off Cortex wrote its own "please open Unreal" card (D-36).
        // One app card instead, which turns control on and opens the editor in one answer.
        if (!decisions) throw new Error('Opening and closing editors is off: ask the user to turn on Settings, Editors.');
        const open = decisions.list().open.find((d) => d.app && d.app.handler === 'editor-enable' && d.app.kind === kind);
        const label = kind === 'unreal' ? 'Unreal Editor' : 'Blender';
        const d = open || decisions.ask({
          question: `Cortex needs ${label} open. Let the app open and close editors for Cortex?`,
          options: [
            { label: 'Turn on and open it now', detail: 'Switches on Settings, Editors. The app opens it now and closes editors it opened 2 minutes after the last editor job.' },
            { label: "No, I'll open it myself", detail: 'Editor control stays off.' },
          ],
          recommended: 1, blocking: true, tag: 'power', app: { handler: 'editor-enable', kind, file: file || null },
        });
        if (!open && notify) await notify({ kind: 'paused', message: `Decision ${d.id}: ${d.question}`, decision: d });
        return ok({ asked: d.id, opened: false, note: 'Editor control is off, so the user was asked. A [decision] line follows; if they turn it on, an [editor] line says when it is ready.' });
      }));
    s.registerTool('editor_close', { description: 'Close an editor Cortex opened, gracefully. Refused for an editor the user opened or while an editor job runs. Pass save true (Unreal only) when the last editor job changes are wanted: the app saves every dirty map and asset first, so no save prompt appears. Leave it false after a job that failed or whose change you want thrown away. A save prompt is reported as blocked: then ask the user (ask_decision kind blocker).', inputSchema: { ...kindArg, save: z.boolean().optional().describe('save dirty Unreal packages before closing') } },
      editorTool(({ kind, save }) => editor.close(kind, { save: !!save })));
    }
    if (showCard) {
      s.registerTool('show_card', {
        description: 'Show the user a card at the top of the Summary tab: a title, up to 400 characters of plain text, and optionally one screenshot under Docs/evidence or .cortex/captures (project-relative path). Use it for a result worth seeing, such as before and after pictures; not for questions (use a decision) or routine progress.',
        inputSchema: { title: z.string().min(1).max(80), text: z.string().max(400).optional(), image: z.string().max(400).optional() },
      }, safe(({ title, text, image }) => showCard({ title, text, image })));
    }
    if (commands) {
      s.registerTool('run_command', {
        description: 'Run one command from .cortex/allowed-commands.json in the app itself: no worker, no tokens, up to 3 hours. For builds, packaging, cooks and test suites, above all ones that run longer than 10 minutes. Give the command as listed. Returns a jobId at once; you are woken when it exits, and job_result gives the exit code and the last lines of its log. A command not on the list is refused: ask with ask_decision (tag power) first.',
        inputSchema: { command: z.string().min(1).max(600), reason: z.string().max(200).optional(), env: z.record(z.string()).optional().describe('per-run settings, NAME: value (e.g. PLAYTEST_SECONDS); no PATH or keys') },
      }, safe(({ command, reason, env }) => {
        const cwd = getProjectPath();
        if (!cwd) throw new Error('no project loaded');
        const entry = commands.resolve(command, cwd);
        const runEnv = validateRunEnv(env);
        const job = runner.start({ worker: 'app-shell', task: entry, mode: 'read', ...(reason ? { reason } : {}), ...(Object.keys(runEnv).length ? { env: runEnv } : {}) });
        return ok({ jobId: job.id, state: job.state, command: entry });
      }));
    }
    s.registerTool('withdraw_decision', {
      description: 'Withdraw an open decision that no longer needs an answer.',
      inputSchema: { id: z.string().regex(/^D-\d+$/), reason: z.string().max(300).optional() },
    }, safe(({ id, reason }) => {
      if (!decisions) throw new Error('decisions are not available');
      return ok(decisions.withdraw(id, reason || ''));
    }));
    s.registerTool('task_update', {
      description: 'Update task metadata, acceptance criteria, dependencies or the matching plan step. This cannot accept, archive or otherwise make the user\'s review decision.',
      inputSchema: {
        taskId: z.string(),
        title: z.string().min(1).max(200).optional(),
        description: z.string().max(4000).optional(),
        acceptanceCriteria: z.array(z.string().min(1).max(500)).max(20).optional(),
        dependencyIds: z.array(z.string()).max(20).optional(),
        planStep: z.string().max(200).optional(),
      },
    }, safe(({ taskId, ...patch }) => {
      if (!tasks) throw new Error('task tools are not available');
      return ok(tasks.update(taskId, patch));
    }));
    return s;
  }

  const send = (res, code, msg) => { if (!res.headersSent) { res.writeHead(code, { 'content-type': 'text/plain' }); } res.end(msg); };

  const server = http.createServer(async (req, res) => {
    try {
      if (!LOOPBACK.has(req.socket.remoteAddress)) return send(res, 403, 'forbidden');
      const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      if (!m || !crypto.timingSafeEqual(sha(m[1]), tokenHash)) return send(res, 401, 'unauthorized');
      if (new URL(req.url, 'http://x').pathname !== '/mcp') return send(res, 404, 'not found');
      if (req.method !== 'POST') return send(res, 405, 'method not allowed');
      const chunks = []; let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY) { send(res, 413, 'too large'); req.destroy(); return; }
        chunks.push(c);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, 'bad json'); }
      // stateless: a fresh server + transport per request
      const mcp = build(res);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close().catch(() => {}); mcp.close().catch(() => {}); });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      send(res, 500, 'internal error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      // After start, an error has no promise to reject: log it instead of losing it.
      server.off('error', reject);
      server.on('error', (e) => log(`cortex mcp server: ${e && e.message}`));
      resolve();
    });
  });
  const url = `http://${host}:${server.address().port}/mcp`;
  const config = { mcpServers: { cortex: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } };
  fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });

  let stopped = false;
  return {
    url,
    _server: () => server, // test hook
    async stop() {
      if (stopped) return;
      stopped = true;
      try { fs.rmSync(configPath, { force: true }); } catch { /* best effort */ }
      for (const w of [...waiters]) w();
      await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    },
  };
}

module.exports = { startCortexMcp, cortexAccept, workerLoad, markUnderused };
