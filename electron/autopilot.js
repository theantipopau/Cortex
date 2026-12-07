'use strict';

const TICK_MS = 15000;
const QUIET_MS = 60000; // idle this long after a turn before nudging, so a turn that just ended can settle
const MAX_FRUITLESS = 2;
const PAUSE_LIMIT_MS = 30 * 60 * 1000;
const UNNAMED_GOAL = 'Autopilot run'; // what the Start button sends when no plan step exists

// plan.md keeps older runs below the current one, newest first (24 Nov: 22 open steps, 12 of them this run's).
// Counting the whole file told Cortex the wrong number and the "all steps are checked" end never came.
/** The checklist of the current plan: the first "# " section that has a checkbox, or the whole text. */
function currentPlan(text) {
  const t = String(text || '');
  const parts = t.split(/^(?=# )/m);
  return parts.find((p) => /^\s*[-*]\s*\[[ xX]\]/m.test(p)) || t;
}

function planCounts(text) {
  const t = String(text || '');
  return { open: (t.match(/^\s*[-*]\s*\[ \]/gm) || []).length, closed: (t.match(/^\s*[-*]\s*\[[xX]\]/gm) || []).length };
}

/** Open steps addressed to the user ("Alex: pick a route", "You: ..."): Cortex cannot delegate those. */
function userSteps(text, userName = '') {
  const names = ['you', 'user', String(userName || '').trim().toLowerCase()].filter(Boolean);
  return (String(text || '').match(/^\s*[-*]\s*\[ \]\s*[^:\n]{1,30}:/gm) || [])
    .filter((l) => names.includes(l.replace(/^\s*[-*]\s*\[ \]\s*/, '').replace(/:$/, '').trim().toLowerCase())).length;
}

function nudgeLine(goal, { open, closed }, remainingMs, user = 0, userName = 'the user') {
  const mins = Math.max(0, Math.round(remainingMs / 60000));
  // 11 Nov: the nudge said "24 steps left, delegate the next step" while several were waiting on Alex.
  if (open && user >= open) return `[autopilot] Goal: ${goal}. All ${open} open steps in the current plan (.cortex/plan.md) wait on ${userName}. Make each one an ask_decision card if it is not one already, then call notify paused. ${mins}m left.`;
  if (open && user) return `[autopilot] Goal: ${goal}. ${open - user} steps left for you in the current plan (.cortex/plan.md) (${user} more wait on ${userName}: keep those as ask_decision cards, do not start them), no jobs running, ${mins}m left. Delegate the next step now, or call notify paused if you need a decision.`;
  if (open) return `[autopilot] Goal: ${goal}. ${open} steps left in the current plan (.cortex/plan.md), no jobs running, ${mins}m left. Delegate the next step now, or call notify paused if you need a decision.`;
  if (closed) return '[autopilot] All steps in the current plan (.cortex/plan.md) are checked. Review the results, then call end_run and notify done with a summary.';
  if (goal === UNNAMED_GOAL) return '[autopilot] A run started with no goal and no plan. Do not invent work: call notify paused and ask the user what to do.';
  return `[autopilot] Goal: ${goal}. ${mins}m left. .cortex/plan.md has no checklist: write one with lines such as - [ ] step, then delegate the first step.`;
}

/**
 * Keeps an Autopilot run moving. Cortex only acts when a message arrives, so a
 * turn that ends with no job running would otherwise sit idle until the deadline.
 * Nudges use the wake queue, which types only into an idle empty composer. It
 * never cancels jobs: at the limit it ends the run and tells Cortex to wrap up.
 * Running out of quota needs no check of its own: no progress stops the run.
 */
function createAutopilot({
  runs, engine, runner, readPlan, notify, isPaused = () => false, clearPaused = () => {}, cortexRunning = () => true, userName = () => '',
  now = Date.now, setEvery = setInterval, clearEvery = clearInterval,
}) {
  let timer = null;
  let idleSince = null;
  let lastSignature = null;
  let fruitless = 0;
  let pausedIdle = false;
  let pausedSince = null;
  let limitWarned = false;
  let ticking = false;
  let startLine = null; // held until Cortex is idle and not waiting on the user

  const reset = () => { idleSince = null; lastSignature = null; fruitless = 0; pausedIdle = false; pausedSince = null; startLine = null; limitWarned = false; };
  const finish = (kind, message) => {
    runs.end();
    reset();
    return Promise.resolve(notify({ kind, message })).catch(() => {});
  };
  const send = (line) => {
    if (engine.queueLine(line)) return true;
    void finish('paused', 'Autopilot stopped: Cortex wake is off, so nothing can keep the run moving.');
    return false;
  };
  const activeJobs = () => runner.list().filter((j) => j && (j.state === 'running' || j.state === 'queued')).length;
  const signature = (plan) => `${String(plan || '')}\n${runner.list().filter((j) => j && j.endedAt).length}`;

  async function tick() {
    const run = runs.status();
    if (!run) { reset(); return; }
    if (run.remainingMs <= 0) {
      engine.queueLine('[autopilot] The run time is up and the run has ended. Start nothing new. Review what finished, then notify done with a summary.');
      await finish('done', `Autopilot reached its time limit. Goal: "${String(run.goal).slice(0, 200)}"`);
      return;
    }
    const info = engine.info();
    if (!limitWarned && String(info.engine || 'claude').startsWith('claude') && Number.isFinite(info.sessionPct) && info.sessionPct >= 90) {
      limitWarned = true;
      engine.queueLine(`[autopilot] Claude 5-hour usage is at ${Math.round(info.sessionPct)}%. Finish the current step, start no new Claude-heavy work, keep Freebuff and Copilot jobs going, and update plan.md so a fresh session can continue.`);
    }
    if (!isPaused()) pausedSince = null;
    if (isPaused()) {
      if (pausedSince === null) pausedSince = now();
      if (now() - pausedSince >= PAUSE_LIMIT_MS) {
        engine.queueLine('[autopilot] The run ended after 30 minutes with no answer. Your question still stands: when the user answers, do what they chose. Start nothing else on your own.');
        await finish('info', `Autopilot ended: paused for 30 minutes with no answer. Goal: "${String(run.goal).slice(0, 160)}"`);
        return;
      }
      // A new turn after the pause means the user answered, so the run can carry on.
      if (!info.busy) pausedIdle = true;
      else if (pausedIdle) { clearPaused(); pausedIdle = false; }
      idleSince = null;
      return;
    }
    if (startLine && !info.busy) { const line = startLine; startLine = null; send(line); idleSince = null; return; }
    if (info.busy || info.wakeQueued > 0 || activeJobs() > 0) { idleSince = null; return; }
    // Cortex on Claude at its 5-hour limit cannot answer a nudge: two nudges were spent on it and the
    // run was ended as "no progress" (12 Nov). Hold the run instead; the app raises the switch card,
    // and nudges resume when the engine changes or the window resets.
    if (String(info.engine || 'claude').startsWith('claude') && Number.isFinite(info.sessionPct) && info.sessionPct >= 100) { idleSince = null; return; }
    if (idleSince === null) { idleSince = now(); return; }
    if (now() - idleSince < QUIET_MS) return;
    const plan = await readPlan();
    if (!runs.status()) return; // the run ended while the plan was being read
    const sig = signature(plan);
    fruitless = sig === lastSignature ? fruitless + 1 : 1;
    lastSignature = sig;
    idleSince = null;
    if (!cortexRunning()) {
      await finish('paused', `Autopilot stopped: Cortex is not running. Pick an engine in the Cortex menu or restart the app. ${String(run.goal).slice(0, 160)}`);
      return;
    }
    if (fruitless > MAX_FRUITLESS) {
      await finish('paused', `Autopilot stopped: no progress after ${MAX_FRUITLESS} nudges. Check Cortex, which may be out of quota or stuck.`);
      return;
    }
    const current = currentPlan(plan);
    send(nudgeLine(run.goal, planCounts(current), run.remainingMs, userSteps(current, userName()), userName() || 'the user'));
  }

  return {
    // The dashboard's Start button: without this, a run is only a timer.
    started(goal) {
      reset();
      clearPaused();
      const st = runs.status();
      const line = goal === UNNAMED_GOAL ? nudgeLine(goal, { open: 0, closed: 0 }, 0) : null;
      if (line) { if (engine.info().busy) startLine = line; else send(line); return; }
      const mins = Math.round((st ? st.remainingMs : 0) / 60000);
      // The plan may hold steps from older work, so Cortex decides whether they fit this goal.
      const first = `[autopilot] Goal: ${goal}. ${mins}m left. Check .cortex/plan.md: if its checklist is not for this goal, write one at the top of the file under a "# " heading, with lines such as - [ ] step. Then delegate the first step.`;
      if (engine.info().busy) startLine = first; else send(first);
    },
    stopped() {
      reset();
      engine.queueLine('[autopilot] The user stopped the run. Start nothing new, and let running jobs finish.');
    },
    tick,
    start() {
      timer = setEvery(() => {
        if (ticking) return;
        ticking = true;
        tick().catch(() => {}).finally(() => { ticking = false; });
      }, TICK_MS);
      if (timer && timer.unref) timer.unref();
    },
    stop() { if (timer) clearEvery(timer); timer = null; },
  };
}

module.exports = { createAutopilot, currentPlan, planCounts, userSteps, nudgeLine, TICK_MS, QUIET_MS, MAX_FRUITLESS, PAUSE_LIMIT_MS };
