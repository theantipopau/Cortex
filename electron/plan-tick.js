'use strict';
// 3.1.5 token trim: Cortex edited plan.md 149 times in 3 days, mostly to tick a step whose task it had
// just accepted. The app now ticks that line on accept; Cortex only ticks when this reports false.
const fsDefault = require('node:fs');
const path = require('node:path');
const { currentPlan } = require('./autopilot');
const { atomicWrite } = require('./cortex-prompt');

const OPEN = /^(\s*[-*]\s*)\[ \](\s*)(.*)$/;
const NO_MATCH = 'no single matching line';

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase()
  .replace(/\s*\([^()]*\)$/, '').replace(/[.,;:]+$/, '').trim();

/** Tick the one open line of the current plan that matches step; anything else changes nothing. */
function tickPlanStep(text, step, jobId) {
  const src = String(text || '');
  const want = norm(step);
  const plan = currentPlan(src);
  const start = src.indexOf(plan);
  const lines = plan.split('\n');
  // 3.1.6: `.` does not match `\r`, so CRLF lines are matched without it and keep it when rewritten.
  const hits = want ? lines.map((l) => l.replace(/\r$/, ''))
    .map((l, i) => (OPEN.test(l) && norm(l.match(OPEN)[3]) === want ? i : -1)).filter((i) => i >= 0) : [];
  if (hits.length !== 1) return { text: src, ticked: false, why: NO_MATCH };
  const i = hits[0];
  const cr = lines[i].endsWith('\r') ? '\r' : '';
  const [, lead, gap, body] = lines[i].slice(0, lines[i].length - cr.length).match(OPEN);
  lines[i] = `${lead}[x]${gap}${body}${/\([^()]*\)\s*$/.test(body) ? '' : ` (${jobId})`}${cr}`;
  return { text: src.slice(0, start) + lines.join('\n') + src.slice(start + plan.length), ticked: true };
}

const at = (j) => Number(j.endedAt || j.startedAt || 0);

/** (task: { planStep, jobs }) -> { planTicked, why? } | null; reads and writes <project>/.cortex/plan.md. */
function createPlanTicker({ getProjectPath, fs = fsDefault }) {
  return (task) => {
    if (!task || !task.planStep) return null;
    const root = getProjectPath();
    if (!root) return { planTicked: false, why: 'no project open' };
    const jobs = [...(task.jobs || [])].sort((a, b) => at(b) - at(a));
    const job = jobs.find((j) => j.state === 'done') || jobs[0];
    const file = path.join(root, '.cortex', 'plan.md');
    const r = tickPlanStep(fs.readFileSync(file, 'utf8'), task.planStep, job ? job.id : 'accepted');
    if (!r.ticked) return { planTicked: false, why: r.why };
    atomicWrite(file, r.text);
    return { planTicked: true };
  };
}

module.exports = { tickPlanStep, createPlanTicker };
