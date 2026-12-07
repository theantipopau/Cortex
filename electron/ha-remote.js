'use strict';
const { INPUT_TEXT_RE, defaultSchedule } = require('./home-assistant');
const { reportedProblem } = require('./jobs');
const { DECIDE_RE } = require('./decision-push');
const { API_WORKERS } = require('./api-workers');

const DEFAULT_ENTITY = 'input_text.cortex_command';
const MAX_TEXT = 255;
const MAX_QUEUE = 3;
const FINAL = new Set(['done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled']);
const IGNORE = new Set(['', 'unknown', 'unavailable']);
const REMOTE_WORKER = 'cortex-remote';

/**
 * Home Assistant remote: polls an input_text helper while enabled, clears it, runs the text as a headless Cortex job.
 * store: { get(): {enabled, entity, sessionId}|null, set(v) }. The text is only ever passed to runner.start (stdin of the job).
 */
function createHaRemote({ ha, runner, store, intervalMs = 5000, schedule = defaultSchedule, onDecide = null }) {
  const cfg = () => ({ enabled: false, entity: DEFAULT_ENTITY, sessionId: null, ...(store.get() || {}) });
  const save = (patch) => store.set({ ...cfg(), ...patch });
  const queue = [];
  let active = false;
  let polling = false;
  let cancel = null;

  const tell = (message) => ha.notify('Cortex', String(message).slice(0, 300)).catch(() => false);

  function waitFinal(job) {
    return new Promise((resolve) => {
      let off = () => {};
      const check = (j) => { if (j.id === job.id && FINAL.has(j.state)) { off(); resolve(j); } };
      off = runner.onUpdate(check);
      const cur = runner.get(job.id);
      if (cur) check(cur);
    });
  }

  async function drain() {
    if (active) return;
    const text = queue.shift();
    if (text === undefined) return;
    active = true;
    try {
      const job = runner.start({ worker: REMOTE_WORKER, task: text, mode: 'read' });
      const fin = await waitFinal(job);
      await tell(reportedProblem(fin) ? `Command ${reportedProblem(fin)}: ${fin.summary || ''}`.trim() : fin.state === 'done' ? (fin.summary || fin.result || 'Done.') : `Command ${fin.state}: ${fin.error || ''}`.trim());
    } catch (e) {
      await tell(`Command failed: ${e && e.message ? e.message : e}`);
    } finally {
      active = false;
      void drain();
    }
  }

  function enqueue(text) {
    if (queue.length >= MAX_QUEUE) { void tell('Cortex is busy: command dropped. Try again later.'); return false; }
    queue.push(text);
    void drain();
    return true;
  }

  async function poll() {
    const c = cfg();
    if (!c.enabled || polling || ha.status() === 'not-configured') return;
    polling = true;
    try {
      const v = await ha.inputText(c.entity);
      if (v === null || IGNORE.has(v.trim().toLowerCase())) return;
      // clear first so a slow job never re-reads the same command; if clearing fails, skip it this round
      if (!(await ha.clearInputText(c.entity))) return;
      // "decide D-29 1" (a tapped phone notification button) answers a card; it never starts a job.
      const m = v.trim().match(DECIDE_RE);
      if (m && onDecide) {
        try { const label = await onDecide(m[1].toUpperCase(), m[2]); await tell(`${m[1].toUpperCase()}: ${label}`); } catch (e) { console.warn('ha decide ignored:', e && e.message); }
        return;
      }
      enqueue(v.trim().slice(0, MAX_TEXT));
    } finally { polling = false; }
  }

  function apply() {
    if (cancel) { cancel(); cancel = null; }
    if (cfg().enabled) cancel = schedule(() => { poll().catch(() => {}); }, intervalMs);
  }

  return {
    poll,
    start: apply,
    stop() { if (cancel) cancel(); cancel = null; },
    info: () => { const c = cfg(); return { enabled: c.enabled, entity: c.entity }; },
    setEnabled(on) { save({ enabled: on === true }); apply(); return this.info(); },
    setEntity(id) {
      if (typeof id !== 'string' || !INPUT_TEXT_RE.test(id) || id.length > 100) throw new Error('Entity id must look like input_text.cortex_command');
      save({ entity: id });
      return this.info();
    },
    sessionId: () => cfg().sessionId,
    setSessionId(id) { if (typeof id === 'string' && id) save({ sessionId: id }); },
    queued: () => queue.length,
  };
}

const num = (n) => String(Math.round(n * 10) / 10);
const WINDOW_RE = { claude_weekly: /week/i, claude_5h: /session|5-hour/i };

/**
 * Pushes usage meters to HA as sensor.cortex_*: every intervalMs and when a value changes. Only meters with data; no secrets.
 * feed(snapshot) takes the same payloads that go to the renderer.
 */
function createHaUsage({ ha, getStatus, intervalMs = 300000, schedule = defaultSchedule }) {
  const snaps = new Map();
  const last = new Map(); // name -> JSON of what was last pushed
  let cancel = null;
  let timer = null;

  const windows = (src) => { const d = snaps.get(src); return d && Array.isArray(d.windows) ? d.windows.filter((w) => w && typeof w.label === 'string') : []; };

  function meters() {
    const out = [];
    const claude = windows('claude-usage').length ? windows('claude-usage') : windows('claude-pane-usage');
    for (const [name, re] of Object.entries(WINDOW_RE)) {
      const w = claude.find((x) => re.test(x.label));
      if (w && Number.isFinite(w.percentUsed)) out.push([name, num(w.percentUsed), { friendly_name: `Cortex ${name.replace('_', ' ')}`, unit_of_measurement: '%', ...(w.resetsAt ? { resets_at: w.resetsAt } : {}) }]);
    }
    const g = windows('antigravity-usage').find((x) => /gemini/i.test(x.label));
    if (g && Number.isFinite(g.percentUsed)) out.push(['antigravity', num(g.percentUsed), { friendly_name: 'Cortex Antigravity', unit_of_measurement: '%', ...(g.resetsAt ? { resets_at: g.resetsAt } : {}) }]);
    const f = windows('freebuff-usage')[0];
    if (f && Number.isFinite(f.limit) && Number.isFinite(f.used)) out.push(['freebuff_hours', num(f.limit - f.used), { friendly_name: 'Cortex Freebuff hours left', unit_of_measurement: 'h', ...(f.resetsAt ? { resets_at: f.resetsAt } : {}) }]);
    const groq = windows('groq-usage').filter((w) => Number.isFinite(w.percentUsed)).sort((a, b) => b.percentUsed - a.percentUsed)[0];
    if (groq) out.push(['groq', num(groq.percentUsed), { friendly_name: 'Cortex Groq', unit_of_measurement: '%', window: groq.label, ...(groq.resetsAt ? { resets_at: groq.resetsAt } : {}) }]);
    for (const { id, label } of API_WORKERS.filter((w) => w.id !== 'groq')) {
      const w = windows(`${id}-usage`).filter((x) => Number.isFinite(x.percentUsed)).sort((a, b) => b.percentUsed - a.percentUsed)[0];
      if (w) out.push([id, num(w.percentUsed), { friendly_name: `Cortex ${label}`, unit_of_measurement: '%', window: w.label, ...(w.resetsAt ? { resets_at: w.resetsAt } : {}) }]);
    }
    const copilot = windows('copilot-usage').find((w) => Number.isFinite(w.percentUsed));
    if (copilot) out.push(['copilot', num(copilot.percentUsed), { friendly_name: 'Cortex Copilot', unit_of_measurement: '%', window: copilot.label, ...(copilot.resetsAt ? { resets_at: copilot.resetsAt } : {}) }]);
    const st = getStatus();
    out.push(['status', st.state, { friendly_name: 'Cortex status', jobs: st.jobs, run_goal: st.run_goal || '' }]);
    return out;
  }

  async function push(force) {
    if (ha.status() === 'not-configured') return;
    for (const [name, state, attrs] of meters()) {
      const k = JSON.stringify([state, attrs]);
      if (!force && last.get(name) === k) continue;
      if (await ha.pushSensor(name, state, attrs).catch(() => false)) last.set(name, k);
    }
  }

  return {
    feed(s) {
      if (!s || !(/^(claude-usage|claude-pane-usage|antigravity-usage|freebuff-usage|copilot-usage)$/.test(s.source) || API_WORKERS.some((w) => s.source === `${w.id}-usage`))) return;
      snaps.set(s.source, s.data);
      this.changed();
    },
    /** call when status inputs (jobs, run, pause) change; debounced to one push per second */
    changed() {
      if (timer) return;
      timer = setTimeout(() => { timer = null; push(false).catch(() => {}); }, 1000);
      if (timer.unref) timer.unref();
    },
    push,
    start() { cancel = schedule(() => { push(true).catch(() => {}); }, intervalMs); },
    stop() { if (cancel) cancel(); cancel = null; if (timer) clearTimeout(timer); timer = null; },
  };
}

/**
 * Fires one Home Assistant event for each terminal job, so automations do not need
 * to poll a sensor. The payload deliberately omits task text and output.
 */
function createHaJobEvents({ ha, runner, event = 'cortex_job_finished' }) {
  const seen = new Set();
  let off = null;

  function publish(job) {
    if (!job || typeof job.id !== 'string' || !FINAL.has(job.state) || seen.has(job.id)) return false;
    seen.add(job.id);
    const duration = job.usage && typeof job.usage.durationMs === 'number'
      ? job.usage.durationMs
      : Math.max(0, (job.endedAt || Date.now()) - job.startedAt);
    const payload = {
      job_id: job.id,
      worker: job.worker,
      state: job.state,
      mode: job.mode,
      model: job.model || null,
      duration_ms: duration,
      changed_files: Array.isArray(job.changedFiles) ? job.changedFiles.length : 0,
      out_of_scope: Array.isArray(job.outOfScope) ? job.outOfScope.length : 0,
      attempt: job.attempt || 1,
      at: new Date().toISOString(),
    };
    void Promise.resolve(ha.call('POST', `events/${event}`, payload)).catch(() => null);
    return true;
  }

  return {
    publish,
    start() {
      if (off || !runner || typeof runner.onUpdate !== 'function') return;
      off = runner.onUpdate(publish);
    },
    stop() { if (off) { off(); off = null; } },
    seen,
  };
}

module.exports = { createHaRemote, createHaUsage, createHaJobEvents, DEFAULT_ENTITY, REMOTE_WORKER };
