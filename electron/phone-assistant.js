'use strict';
const { clean, projectTelemetry } = require('./wall-state');

// The phone's voice: answers spoken questions about Cortex, its workers, this PC and Home Assistant.
// Read-only: it sees a short redacted digest of state the app already keeps, and it can change nothing.
const RUNNING = new Set(['queued', 'running']);
const HISTORY_TURNS = 6; // user + assistant messages kept per device
const MAX_DEVICES = 8;

const PERSONA = [
  'You are JARVIS, the voice of Cortex: a calm, dry-witted British AI butler who runs a team of AI coding workers on the user\'s PC.',
  'Address the user as "Sir" now and then, not in every sentence. Your words are spoken aloud on a phone: two to four short sentences,',
  'plain words, no lists, no markdown, no file paths read out in full, numbers rounded. Answer only from the status below; if it does not',
  'say, say you do not know. You cannot start, stop or change anything yet: if asked to, say that comes in a later update.',
].join(' ');

const mins = (ms) => Math.max(0, Math.round(ms / 60000));
const ago = (ms) => (ms < 60000 ? 'just now' : `${mins(ms)} min ago`);
const pct = (m) => (m && Number.isFinite(m.value) ? `${Math.round(m.value)}%` : null);
const gb = (b) => Math.round((b / 1024 ** 3) * 10) / 10;
const line = (s, max = 160) => clean(String(s || '').replace(/\s+/g, ' ').trim(), max);

/** Short plain-text status for the model. input: { project, engine, jobs, telemetry, decisions, run, ha, net }. */
function digest(input, { now = Date.now() } = {}) {
  const s = input || {};
  const out = [];
  if (s.project) out.push(`Project: ${line(s.project, 80)}`);
  const e = s.engine;
  if (e) out.push(`Cortex engine ${line(e.engine, 40)}: ${e.busy ? 'working' : e.resting ? 'resting' : 'idle'}, ${e.jobs || 0} job(s) running.`);
  const jobs = Array.isArray(s.jobs) ? s.jobs.filter((j) => j && j.worker) : [];
  const running = jobs.filter((j) => RUNNING.has(j.state));
  const ended = jobs.filter((j) => !RUNNING.has(j.state)).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)).slice(0, 6);
  if (!jobs.length) out.push('No jobs yet this session.');
  for (const j of running) out.push(`- ${j.worker}${j.model ? ` (${line(j.model, 40)})` : ''} ${j.state} ${mins(now - (j.startedAt || now))} min: ${line(j.task, 120)}`);
  if (ended.length) out.push('Recent jobs:');
  for (const j of ended) out.push(`- ${j.worker} ${j.state} ${ago(now - (j.endedAt || now))}: ${line(j.summary || j.error || j.task, 160)}`);
  const open = Array.isArray(s.decisions) ? s.decisions : [];
  if (open.length) out.push(`Waiting for the user: ${open.slice(0, 3).map((d) => `${line(d.id, 12)}: ${line(d.question, 140)}`).join(' | ')}`);
  if (s.run && s.run.goal) out.push(`Autopilot: ${line(s.run.goal, 200)} (${mins(s.run.remainingMs || 0)} min left).`);
  const t = projectTelemetry(s.telemetry);
  if (t) {
    const m = t.system.memory;
    const d = t.system.disk;
    out.push(`PC: ${[
      pct(t.system.cpu) && `CPU ${pct(t.system.cpu)}`,
      Number.isFinite(m.usedBytes) && Number.isFinite(m.totalBytes) && `RAM ${gb(m.usedBytes)} of ${gb(m.totalBytes)} GB`,
      pct(t.gpu.utilization) && `GPU ${pct(t.gpu.utilization)}`,
      Number.isFinite(d.freeBytes) && `disk ${d.drive || ''} ${Math.round(gb(d.freeBytes))} GB free`.replace('  ', ' '),
    ].filter(Boolean).join(', ')}.`);
  }
  if (s.ha) out.push(`Home Assistant: ${line(s.ha, 40)}.`);
  if (s.net) out.push(`Network: ${line(s.net, 80)}.`);
  return out.join('\n').slice(0, 3800);
}

/**
 * local: { available(), chat(messages, {signal}) -> text } | null (llama-server first: free and private);
 * groq: ({ messages, signal }) -> { text } (throws when no key).
 */
function createPhoneAssistant({ getState, local = null, groq, now = Date.now, timeoutMs = 20000 }) {
  const histories = new Map(); // device id -> messages
  async function ask(messages) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      let up = false;
      try { up = !!(local && local.available()); } catch { up = false; }
      if (up) {
        try { const t = String(await local.chat(messages, { signal: ctl.signal }) || '').trim(); if (t) return t; } catch { /* fall through to Groq */ }
      }
      const r = await groq({ messages, signal: ctl.signal });
      return String((r && r.text) || '').trim();
    } finally { clearTimeout(timer); }
  }
  return {
    async answer(device, question) {
      const q = String(question || '').trim().slice(0, 1000);
      if (!q) throw new Error('nothing to answer');
      const past = histories.get(device) || [];
      const system = `${PERSONA}\n\nStatus at ${new Date(now()).toLocaleString('en-AU')}:\n${digest(getState(), { now: now() })}`;
      const reply = await ask([{ role: 'system', content: system }, ...past, { role: 'user', content: q }]);
      if (!reply) throw new Error('the model gave no answer');
      histories.delete(device); // re-insert: the oldest device drops first
      histories.set(device, [...past, { role: 'user', content: q }, { role: 'assistant', content: reply }].slice(-HISTORY_TURNS));
      if (histories.size > MAX_DEVICES) histories.delete(histories.keys().next().value);
      return reply;
    },
    forget: (device) => histories.delete(device),
  };
}

module.exports = { digest, createPhoneAssistant, PERSONA };
