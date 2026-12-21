'use strict';
const { CLAUDE_MODEL, ENGINES, ENGINE_MODEL } = require('./workers');
const { stripAnsi } = require('./usage-parse');
const { reportedProblem } = require('./jobs');
const { hasCortexReady } = require('./cortex-ready');
const { createHandshakeSubmitter, composerHasUnchangedDraft } = require('./cortex-submit');

// Only Claude Code's hard-limit messages. On 2026-11-09 the loose /limit reached/
// matched Autopilot's own "[autopilot] ..." line, and "Approaching usage limit"
// at 92% switched Cortex off Opus. Lines the app sends are skipped.
const LIMIT_TEXT = /hit your (?:[\w-]+ )?limit|reached your (?:[\w-]+ )?(?:usage )?limit|(?:usage|5-hour|session|weekly|opus|fable) limit reached|out of usage/i;
const LIMIT_SKIP = /approaching|\[(?:autopilot|cortex|decision)\]/i;
const limitHit = (text) => text.split(/\r?\n/).some((l) => !LIMIT_SKIP.test(l) && LIMIT_TEXT.test(l));
const IDLE_MS = 60000;
const TICK_MS = 15000;
const SOFT_PCT = 85; // Opus at this share of the shared week: offer the cheaper tier
// Plans that include Fable include it for up to half the week; past that it is billed as usage credits.
// Half of the whole week is the first point where Fable alone could have used its share.
const FABLE_SOFT_PCT = 50;
const SESSION_FULL_PCT = 95; // at this 5-hour reading a limit message is for every Claude model, not just Fable
const WAKE_QUIET_MS = 10000; // legacy fallback only when no rendered screen is available
const WAKE_BUSY_MS = 30 * 60 * 1000; // busy with a queued report: offer an interrupt, never take it
const WAKE_BLOCKED_MS = 2 * 60 * 1000; // idle pane, text in the composer: tell the user, type nothing over it
const WAKE_STUCK_MS = WAKE_BUSY_MS; // compatibility export; no automatic interrupt path
const WAKE_SUMMARY_MAX = 180;
const WAKE_GATHER_MS = 2 * 60 * 1000; // hold a result this long while other jobs run, to batch wakes (was 20 s: 26 Nov, 7 wakes in 20 min with jobs minutes apart)
const WAKE_CONFIRM_MS = 10000; // a submitted wake only counts once a turn visibly starts
const WAKE_SUMMARY_WAIT_MS = 30000; // extra time for job summaries before the wake is typed; the confirm window starts at typing
const WAKE_ATTEMPTS = 2; // one initial submit plus one resubmit at the next idle box
const REST_MS = 30000;
const EMIT_MIN_MS = 1000; // idle counters change continuously; keep status frames to about one per second
const STARTUP_TIMEOUT_MS = 60000;
const STARTUP_ACTIVE_TIMEOUT_MS = 180000;
const STARTUP_RETRY_TIMEOUT_MS = 60000;
const STARTUP_MAX_MS = STARTUP_ACTIVE_TIMEOUT_MS * 2;
const MAX_PENDING = 8;
const WAKE_ID_CAP = 50; // enough history for the debug fields without growing forever
const ADVISOR = 'cortex';
const STARTUP_WORK = /\b(?:thinking|working|processing|planning|reading|searching|running|tool|tools|bash|edit|grep|esc(?:ape)? to interrupt)\b|[\u2800-\u28ff\u25d0-\u25d3\u25f4-\u25f7]/i;
// Auto-switch only moves forward through this chain: both Claude tiers share one
// weekly quota. An engine with no known headroom is skipped, never guessed.
const FORWARD = ENGINES.reduce((out, engine, i) => ({ ...out, [engine]: ENGINES.slice(i + 1) }), {});
const READING_STALE_MS = 6 * 60 * 60 * 1000;
// Copilot as Cortex spends monthly credits on every turn: leave it at 85% (the
// job tier rule for cheap reads only), and go back to Claude once the 5-hour
// window that pushed Cortex off it has reset.
const COPILOT_ENGINE_MAX = 85;
const CLAUDE_BACK_PCT = 50;
const COMPACT_WAKES = 30; // or after this many delivered wakes...
const COMPACT_WAKES_MIN = 70000; // ...once the context is at least this big
const COMPACT_LONG_JOB_MS = 10 * 60 * 1000;
// 30 Nov: Cortex started a job every few minutes, so the running-job wait never ended and the context
// grew from 128k to 233k, every wake re-reading it. Above this ceiling running jobs no longer delay /compact.
const COMPACT_FORCE_AT = 125000; // 3.1.5: median context was 106k, compact sooner
const COMPACT_AT = 100000; // 3.1.5 token trim (was 135k; 15 Nov: 150k plus the wait landed at 156-163k)
const cutWord = (t, n) => (t.length <= n ? t : `${t.slice(0, n).replace(/\s+\S*$/, '')}…`);
/** 3.1.5 token trim: files, first blocker and out-of-scope paths ride the wake line, so Cortex
 * needs job_result (about 3.6k chars each, 245 calls in 3 days) only to review or for failures. */
function wakeDetails(row) {
  const files = Array.isArray(row.files) ? row.files : [];
  const blockers = Array.isArray(row.blockers) ? row.blockers : [];
  const out = Array.isArray(row.outOfScope) ? row.outOfScope : [];
  const first = blockers.length ? String(blockers[0]).replace(/\s+/g, ' ').trim() : '';
  return (files.length ? ` · files: ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` (+${files.length - 3})` : ''}` : '')
    + (first ? ` · blockers: ${cutWord(first, 100)}` : '')
    + (out.length ? ` · OUT OF SCOPE: ${out[0]}` : '');
}
/** Many wakes re-read a mid-size context as often as a few re-read a big one. */
// 3.1.7 (6 Dec review R2): the first call after /compact read 108k (tools, prompt and summary), so with
// COMPACT_AT below that floor Cortex compacted every 15 minutes without end. Compact above the measured floor.
const COMPACT_HEADROOM = 40000;
const compactThreshold = (floor) => (floor ? Math.max(COMPACT_AT, floor + COMPACT_HEADROOM) : COMPACT_AT);
const compactDue = (tokens, wakes, floor = null) => tokens !== null && (tokens >= compactThreshold(floor) || (wakes >= COMPACT_WAKES && tokens >= Math.max(COMPACT_WAKES_MIN, (floor || 0) + 20000))); // 3.1.7 final review (I2): the wake rule respects the floor too. 2026-11-09 run: 77k to 246k in 1h40m; 150k cuts the re-read near the top
const COMPACT_GAP_MS = 15 * 60 * 1000;
const CLI_UPDATE_RE = /Update available!\s*Run:\s*([A-Za-z0-9 ._:@/-]{3,80}?)(?:\s{2,}|\r|\n|$)/;
const FAILED_RETRY_MS = 30 * 60 * 1000;
const FINAL = new Set(['done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled']);
const isClaude = (e) => Object.hasOwn(CLAUDE_MODEL, e);
const hasStartupWork = (text) => STARTUP_WORK.test(stripAnsi(String(text || '')));

/**
 * Which engine runs the Cortex pane (Opus, Sonnet, Codex) and when to suggest switching.
 * `store` persists { engine, auto, wake }; `restart(engine)` rebuilds only the Cortex pane;
 * `write(text)` types a wake message into that pane; `notify` is toast + HA push.
 * Suggestions, switches and wake-ups never delegate work by typing: the only typed text is a job report.
 */
function createCortexEngine({ store, restart, send, notify = async () => {}, write = () => {}, summarize = null, seatsLine = null, resendHandshake = () => {}, onWake = () => {}, isAvailable = () => true, now = Date.now, setTimer = setInterval, clearTimer = clearInterval, setTimeout: setStartupTimer = setTimeout, clearTimeout: clearStartupTimer = clearTimeout }) {
  const saved = store.get() || {};
  let engine = ENGINES.includes(saved.engine) ? saved.engine : 'claude';
  let auto = saved.auto === true;
  let wake = saved.wake !== false;
  let compact = saved.compact !== false; // auto /compact when idle and over COMPACT_AT tokens
  let lastCompactAt = -Infinity;
  let tokensAtCompact = null; // the reading that triggered the last /compact
  let wakesSinceCompact = 0;
  let newestRunningAt = 0; // start of the most recent running job; Infinity when one has no start time
  let opusMeter = null; // { calls, cacheRead } for the current Cortex session
  let subagents = []; // Cortex's own Claude subagents, metadata only
  let weekPct = null; // latest Claude week window percentUsed, null until seen
  let sessionPct = null; // latest Claude 5-hour window percentUsed
  let lastSwitch = null; // { from, to, why, at } for the header
  let codexPct = null;
  let copilotPct = null;
  let freebuffPct = null; // percent of the current Freebuff hours window still available
  // When each reading was taken. A reading older than READING_STALE_MS never
  // authorizes a switch: on 2026-11-08 a 4-day-old Codex reading did.
  const readingAt = { claude: 0, codex: 0, copilot: 0, freebuff: 0 };
  const failedUntil = new Map(); // engine -> time before which auto-switch will not try it again
  let weekFullSeen = false; // week was >= 100 while on a Claude tier, so "back to Claude" makes sense when it drops
  let fablePastHalf = false; // the user picked Fable when the week was already past half: do not move them straight back
  let textHit = false;
  let textHitPct = null; // 5-hour reading when the limit text appeared
  let dismissedFor = null; // the suggestion the user said no to; a different target may still show
  let running = 0;
  let lastOut = now();
  let pending = []; // unique finished jobs not yet confirmed as delivered to Cortex
  let pendingSince = 0;
  // A job moves pending -> delivered on a confirmed turn, then delivered ->
  // reviewed when job_result reads it. Neither set ever feeds a new wake; they
  // only keep a repeated runner emit from re-queueing the same result.
  let wakeDelivered = new Set();
  let wakeReviewed = new Set();
  let wakeSubmitting = false; // text was written; waiting for a visible turn start
  let wakeStalled = false; // both sends failed and the unchanged draft is still in the composer
  let wakeMessage = '';
  let wakeIds = new Set(); // the pending rows the current wake carries; only they leave pending on confirmation
  let wakeAttempts = 0;
  let wakeSubmittedAt = 0;
  let wakeTimer = null;
  let gatherTimer = null;
  let lastScreen = null; // rendered composer state; null falls back to quiet output
  let lastEmitState = '';
  let lastEmitPayload = '';
  let lastEmitAt = 0;
  let emitTimer = null;
  let timer = null;
  let startup = 'idle'; // starting | retrying | blocked | ready | error; enforced for no-flag engines only
  let startupRetry = 0;
  let startupUnconfirmed = false;
  let startupEvidence = null; // confirmation | idle-prompt
  let startupDetail = null;
  let startupIdle = false; // the rendered composer is at its prompt
  let startupTimer = null;
  let startupStartedAt = 0;
  let startupWorking = false;
  let startupWorked = false;
  let startupConfirmed = false; // a real "Cortex ready" was seen in this startup
  let startupAccepted = false; // rendered evidence proved the handshake left the composer
  let startupUncertain = false; // no acceptance evidence yet; no automatic failure
  let startupSubmissionEvidence = null;

  const weekFull = () => weekPct !== null && weekPct >= 100;
  const quiet = () => now() - lastOut;
  // Only a real working state blocks an update: cursor-blink repaints keep the
  // pane from ever going quiet, so quiet time must not be treated as busy.
  const startupBusy = () => startup === 'starting' || startup === 'initialising' || startup === 'retrying';
  // Production always has a rendered screen. The quiet fallback exists only for
  // the focused engine tests that have no terminal mirror.
  const paneIdle = () => (lastScreen ? lastScreen.idle === true && lastScreen.busy !== true : quiet() >= WAKE_QUIET_MS);
  // Only "worker available again" notes while jobs run: held for the next result, never worth a warning or an interrupt.
  const onlyHeld = () => running > 0 && pending.length > 0 && pending.every((j) => j.state === 'available');
  const wakeBlocked = () => pending.length > 0 && !onlyHeld() && !wakeSubmitting && !wakeStalled && pendingSince > 0 && now() - pendingSince >= WAKE_BLOCKED_MS
    && !!lastScreen && lastScreen.busy !== true && lastScreen.idle !== true;
  let wakeBlockedTold = false;
  let contextTokens = null;
  let sessionModel = null; // the model id Claude Code recorded for the Cortex session
  let contextFloor = null; // first reading after the last compaction (cortex-context readCortexFloor)
  let lineSeq = 0; // 3.1.6: unique chat line ids, even two in the same millisecond
  const typedLines = new Set(); // chat line ids already typed into the CLI (bounded)
  const delivery = (id, state) => { try { send('chat:delivery', { id, state }); } catch { /* the chat falls back to text matching */ } };
  let cliUpdate = null; // the CLI's own "Update available! Run: …" command
  let cortexDown = false; // the watchdog saw no running Cortex pane for 2 minutes

  // Null means unknown, which never authorizes an automatic switch.
  const rawHeadroom = (target) => {
    if (isClaude(target)) return weekPct === null ? null : 100 - weekPct;
    if (target === 'codex') return codexPct === null ? null : 100 - codexPct;
    if (target === 'copilot') return copilotPct === null ? null : 100 - copilotPct;
    if (target === 'freebuff') return freebuffPct;
    return null;
  };
  const readingKey = (target) => (isClaude(target) ? 'claude' : target);
  // Unknown (null) when the engine cannot start, failed recently, or its reading is stale.
  const headroom = (target) => {
    let ok = true;
    try { ok = isAvailable(target) !== false; } catch { ok = false; }
    if (!ok || (failedUntil.get(target) || 0) > now()) return null;
    const at = readingAt[readingKey(target)] || 0;
    if (at && now() - at > READING_STALE_MS) return null;
    return rawHeadroom(target);
  };
  // Every Claude tier shares the 5-hour and weekly limits, so a hard hit on one skips them all.
  const nextWithRoom = (from, { skipClaude = false } = {}) => (FORWARD[from] || []).find((e) => {
    if (skipClaude && isClaude(e)) return false;
    const h = headroom(e);
    return h !== null && h > 0;
  }) || null;

  const rawSuggest = () => {
    if (engine === 'claude-fable' && !weekFull()) {
      if (textHit && !(sessionPct >= SESSION_FULL_PCT)) return 'claude'; // Fable's own limit: Opus still has room
      if (!textHit && weekPct >= SOFT_PCT) return 'claude-sonnet';
      if (!textHit && weekPct >= FABLE_SOFT_PCT && !fablePastHalf) return 'claude';
    }
    if (isClaude(engine) && (weekFull() || textHit)) return nextWithRoom(engine, { skipClaude: true });
    if (engine === 'claude' && !weekFull() && weekPct !== null && weekPct >= SOFT_PCT) return 'claude-sonnet';
    if (!isClaude(engine) && lastSwitch && lastSwitch.why === 'limit reached' && sessionPct !== null && sessionPct < CLAUDE_BACK_PCT && !weekFull() && (headroom('claude') || 0) > 0) return 'claude';
    if (engine === 'copilot' && copilotPct !== null && copilotPct >= COPILOT_ENGINE_MAX) return nextWithRoom(engine);
    if (!isClaude(engine) && engine !== 'claude-sonnet' && headroom(engine) !== null && headroom(engine) <= 0) return nextWithRoom(engine);
    if (!isClaude(engine) && weekFullSeen && weekPct !== null && weekPct < 100) return 'claude';
    return null;
  };
  const suggest = () => { const s = rawSuggest(); return s && s !== dismissedFor ? s : null; };
  const rememberWakeId = (set, id) => {
    set.delete(id);
    set.add(id);
    while (set.size > WAKE_ID_CAP) set.delete(set.values().next().value);
  };
  const info = () => ({
    engine, auto, wake, suggest: suggest(), resting: running > 0 && quiet() >= REST_MS, busy: startupBusy() || !!(lastScreen && lastScreen.busy === true), jobs: running, startup,
    startupUnconfirmed, startupEvidence, startupDetail, startupAccepted, startupUncertain, startupSubmissionEvidence,
    wakeQueued: pending.length,
    wakePendingJobIds: pending.map((j) => j.id),
    wakeDeliveredJobIds: [...wakeDelivered],
    wakeReviewedJobIds: [...wakeReviewed],
    wakeWaitingMs: pending.length && pendingSince ? Math.max(0, now() - pendingSince) : 0,
    wakeState: pending.length ? (wakeStalled ? 'stalled' : wakeSubmitting ? 'submitting' : 'waiting') : 'idle',
    wakeStalled,
    wakeAttempts,
    wakeConfirmMs: wakeSubmitting ? Math.max(0, WAKE_CONFIRM_MS - (now() - wakeSubmittedAt)) : 0,
    wakeNeedsInterrupt: pending.length > 0 && !onlyHeld() && !paneIdle() && pendingSince > 0 && now() - pendingSince >= WAKE_BUSY_MS,
    wakeBlocked: wakeBlocked(),
    contextTokens,
    compactAt: compactThreshold(contextFloor), // 3.1.6 chat v2: the header's meter reads the compaction point from here
    cortexDown,
    cliUpdate,
    compact,
    opusMeter,
    // A reading from before an engine switch names the other family: leave it out.
    ...(sessionModel && CLAUDE_MODEL[engine] && sessionModel.includes(CLAUDE_MODEL[engine]) ? { sessionModel } : {}),
    subagents,
    sessionPct,
    limitHit: textHit,
    lastSwitch,
  });
  // The waiting/confirmation counters change on every tick. Only those time-only
  // changes are throttled; a real state transition still publishes immediately.
  // busy is a live probe (cursor repaints can flip it), not a state transition:
  // update checks read it on demand, so it must not drive idle emissions.
  const emitState = (payload) => JSON.stringify({ ...payload, wakeWaitingMs: 0, wakeConfirmMs: 0, busy: false });
  const publish = (payload, state) => {
    lastEmitState = state;
    lastEmitPayload = JSON.stringify(payload);
    lastEmitAt = now();
    send('cortex:engine', payload);
  };
  function flushEmit() {
    emitTimer = null;
    const payload = info();
    const state = emitState(payload);
    if (JSON.stringify(payload) === lastEmitPayload) return;
    publish(payload, state);
  }
  const emit = () => {
    if (!pending.length) wakeBlockedTold = false;
    else if (wakeBlocked() && !wakeBlockedTold) {
      wakeBlockedTold = true;
      void Promise.resolve(notify({ kind: 'info', message: 'Worker results are waiting: an open question or text in the Cortex composer is holding them back. Answer it, or send or clear the text.' })).catch(() => {});
    }
    const payload = info();
    const full = JSON.stringify(payload);
    const state = emitState(payload);
    if (full === lastEmitPayload) return;
    if (state !== lastEmitState || now() - lastEmitAt >= EMIT_MIN_MS) {
      if (emitTimer) { clearStartupTimer(emitTimer); emitTimer = null; }
      publish(payload, state);
      return;
    }
    if (emitTimer) return;
    emitTimer = setStartupTimer(flushEmit, Math.max(0, EMIT_MIN_MS - (now() - lastEmitAt)));
    if (emitTimer && emitTimer.unref) emitTimer.unref();
  };
  const persist = () => { try { store.set({ engine, auto, wake, compact }); } catch { /* best effort */ } };
  // Every Cortex call re-reads its whole context. When it is large and Cortex
  // has nothing to do, /compact shrinks it before the next wake pays for it.
  function maybeCompact() {
    if (!compact || !isClaude(engine) || !compactDue(contextTokens, wakesSinceCompact, contextFloor)) return;
    // 13 Nov: a job was nearly always running, so a 155k context never compacted. Long
    // jobs (all running over 10 min) no longer block it; a result that lands mid-compact queues.
    const jobsBlock = running > 0 && contextTokens <= Math.max(COMPACT_FORCE_AT, compactThreshold(contextFloor) + 25000) && !(newestRunningAt > 0 && now() - newestRunningAt >= COMPACT_LONG_JOB_MS);
    if (jobsBlock || pending.length || wakeSubmitting || prompt.active() || !paneIdle()) return;
    if (now() - lastCompactAt < COMPACT_GAP_MS) return;
    // 15 Nov: with Claude at its 5-hour limit /compact did nothing, and the same 151k reading re-sent it
    // every 15 min for 3 h. Compact again only after the context reading has changed.
    if (contextTokens === tokensAtCompact) return;
    lastCompactAt = now();
    tokensAtCompact = contextTokens;
    wakesSinceCompact = 0;
    try {
      write('/compact');
      const t = setStartupTimer(() => { try { write('\r'); } catch { /* pane gone */ } }, 400);
      if (t && t.unref) t.unref();
    } catch { return; }
    void Promise.resolve(notify({ kind: 'info', message: `Cortex context was ${Math.round(contextTokens / 1000)}k: compacted while idle.` })).catch(() => {});
  }

  const prompt = createHandshakeSubmitter({
    write,
    onAccepted: () => confirmWake(),
    onRetry: (reason) => {
      if (!wakeSubmitting || !pending.length) return;
      try { onWake({ state: 'retry', jobs: pending.map((j) => j.id), reason, at: new Date(now()).toISOString() }); } catch { /* status is best effort */ }
      emit();
    },
    onFail: (detail) => {
      if (wakeSubmitting) {
        wakeSubmitting = false;
        wakeStalled = false;
        clearWakeTimer();
        try { onWake({ state: 'failed', jobs: pending.map((j) => j.id), reason: detail, at: new Date(now()).toISOString() }); } catch { /* status is best effort */ }
        emit();
      }
      if (startupConfirmed || startupAccepted || (startup !== 'starting' && startup !== 'retrying')) return;
      startup = 'error';
      startupUnconfirmed = false;
      startupEvidence = null;
      startupDetail = detail;
      startupIdle = false;
      clearStartup();
      emit();
    },
  });

  function clearStartup() {
    if (startupTimer) { clearStartupTimer(startupTimer); startupTimer = null; }
  }

  function markReady(evidence, unconfirmed = false) {
    if (evidence === 'confirmation') startupConfirmed = true;
    startup = 'ready';
    startupRetry = 0;
    startupWorking = false;
    startupWorked = false;
    startupStartedAt = 0;
    startupUnconfirmed = unconfirmed;
    startupEvidence = evidence;
    startupDetail = null;
    startupIdle = false;
    startupAccepted = false;
    startupUncertain = false;
    startupSubmissionEvidence = null;
    clearStartup();
    emit();
  }

  function startupTimeout() {
    startupTimer = null;
    const elapsed = startupStartedAt ? now() - startupStartedAt : 0;
    // Once the turn was visibly accepted, the remaining budget is for model
    // confirmation. A missing reply is not a failed submission and must not
    // cause another Enter or a pane restart.
    if (startupAccepted) {
      startup = 'error';
      startupAccepted = false;
      startupUncertain = false;
      startupUnconfirmed = false;
      startupEvidence = null;
      startupDetail = 'Cortex confirmation timed out';
      startupIdle = false;
      startupWorking = false;
      startupWorked = false;
      startupStartedAt = 0;
      emit();
      return;
    }
    if (startupUncertain) {
      startup = 'error';
      startupUncertain = false;
      startupDetail = 'handshake submission unconfirmed';
      startupIdle = false;
      startupWorking = false;
      startupWorked = false;
      startupStartedAt = 0;
      emit();
      return;
    }
    // A visible spinner or thinking/tool output can keep the CLI working past
    // the silent budget. Extend to the hard cap, then give the retry a chance.
    if (startupWorking && elapsed < STARTUP_ACTIVE_TIMEOUT_MS) {
      startupTimer = setStartupTimer(startupTimeout, Math.max(1000, STARTUP_ACTIVE_TIMEOUT_MS - elapsed));
      if (startupTimer && startupTimer.unref) startupTimer.unref();
      return;
    }
    // The composer is visible: the engine reached a prompt but the handshake
    // confirmation never arrived. Do not leave the UI on SWITCHING forever.
    if (startupIdle) {
      markReady('idle-prompt', true);
      return;
    }
    if (startupRetry < 1) {
      startupRetry = 1;
      startup = 'retrying';
      startupWorking = false;
      startupStartedAt = 0;
      emit();
      try { restart(engine); beginStartup(); } catch { startup = 'error'; clearStartup(); emit(); }
      return;
    }
    startup = 'error';
    clearStartup();
    startupIdle = false;
    startupWorking = false;
    startupWorked = false;
    startupStartedAt = 0;
    emit();
  }

  function beginStartup() {
    const retrying = startup === 'retrying';
    clearStartup();
    startupConfirmed = false;
    startupUnconfirmed = false;
    startupEvidence = null;
    startupDetail = null;
    startupIdle = false;
    startupStartedAt = 0;
    startupWorking = false;
    startupWorked = false;
    startupAccepted = false;
    startupUncertain = false;
    startupSubmissionEvidence = null;
    if (engine !== 'freebuff' && engine !== 'copilot') { startup = 'ready'; startupRetry = 0; emit(); return; }
    if (!retrying) startupRetry = 0;
    startup = retrying ? 'retrying' : 'starting';
    emit();
  }

  /** A bounded startup gate may report a recoverable blocked state before submit. */
  function startupBlocked(detail) {
    if (startup === 'ready' || startupConfirmed || startupAccepted) return info();
    startup = 'blocked';
    startupUnconfirmed = false;
    startupEvidence = null;
    startupDetail = String(detail || 'startup blocked');
    startupIdle = false;
    startupStartedAt = 0;
    startupWorking = false;
    startupWorked = false;
    startupUncertain = false;
    clearStartup();
    emit();
    return info();
  }

  /** Arm the readiness clock only after the initial handshake Enter was written. */
  function handshakeSubmitted() {
    if (startup !== 'starting' && startup !== 'retrying' && startup !== 'blocked') return info();
    startupAccepted = false;
    startupUncertain = false;
    startupSubmissionEvidence = null;
    if (startup === 'blocked') {
      startup = 'starting';
      startupUnconfirmed = false;
      startupEvidence = null;
      startupDetail = null;
    }
    if (startupTimer) return info();
    startupStartedAt = now();
    startupWorking = false;
    startupTimer = setStartupTimer(startupTimeout, STARTUP_TIMEOUT_MS);
    if (startupTimer && startupTimer.unref) startupTimer.unref();
    return info();
  }

  /** The rendered screen showed the handshake became a turn; wait for Cortex. */
  function handshakeAccepted(evidence) {
    if (startup === 'ready' || startupConfirmed) return info();
    startupAccepted = true;
    startupUncertain = false;
    startupSubmissionEvidence = evidence || 'composer-cleared';
    startup = 'initialising';
    startupDetail = 'Initialising Cortex';
    startupUnconfirmed = false;
    startupEvidence = null;
    emit();
    return info();
  }

  /** No rendered acceptance yet. Keep watching; only a real draft may retry. */
  function handshakeUncertain(reason) {
    if (startup === 'ready' || startupConfirmed || startupAccepted) return info();
    startupUncertain = true;
    startup = 'uncertain';
    startupDetail = String(reason || 'handshake submission uncertain');
    startupSubmissionEvidence = null;
    startupUnconfirmed = false;
    startupEvidence = null;
    emit();
    return info();
  }

  function resetStartup() {
    clearStartup();
    startup = 'idle';
    startupRetry = 0;
    startupConfirmed = false;
    startupUnconfirmed = false;
    startupEvidence = null;
    startupDetail = null;
    startupIdle = false;
    startupStartedAt = 0;
    startupWorking = false;
    startupAccepted = false;
    startupUncertain = false;
    startupSubmissionEvidence = null;
    prompt.cancel();
  }

  /** A new Cortex session on the same engine: the context starts small again. */
  function freshSession() {
    resetStartup();
    contextTokens = null;
    opusMeter = null;
    restart(engine);
    lastOut = now();
    emit();
    return info();
  }

  function setEngine(next) {
    if (!ENGINES.includes(next)) throw new Error('unknown engine');
    if (next === engine) return info();
    const previous = engine;
    engine = next;
    resetStartup();
    textHit = false; textHitPct = null; dismissedFor = null;
    fablePastHalf = next === 'claude-fable' && weekPct >= FABLE_SOFT_PCT;
    if (isClaude(next)) weekFullSeen = false;
    persist();
    try {
      restart(engine);
    } catch (e) {
      // Never leave the app without a Cortex: go back to the engine that ran.
      const failed = engine;
      failedUntil.set(failed, now() + FAILED_RETRY_MS);
      engine = previous;
      persist();
      try { restart(engine); } catch { /* the watchdog reports a missing pane */ }
      emit();
      const err = new Error(`Cortex could not start on ${ENGINE_MODEL[failed] || failed} (${e && e.message ? e.message : e}); staying on ${ENGINE_MODEL[engine] || engine}.`);
      err.reverted = true;
      throw err;
    }
    lastOut = now();
    emit();
    return info();
  }

  const clearWakeTimer = () => { if (wakeTimer) { clearStartupTimer(wakeTimer); wakeTimer = null; } };
  const resetWake = () => { clearWakeTimer(); wakeSubmitting = false; wakeStalled = false; wakeAttempts = 0; wakeSubmittedAt = 0; };

  // A wake is delivered only when Cortex has visibly started a new turn. Text
  // written into a busy composer can be swallowed by the TUI (the 2.5.2 trace:
  // delivered at 08:46:37.970, Enter at 38.385 and 44.401, no turn), so the
  // queue stays intact until a busy indicator or new model output proves it.
  function confirmWake() {
    if ((!wakeSubmitting && !wakeStalled) || !pending.length) return;
    const items = pending.filter((j) => wakeIds.has(j.id));
    const queuedAt = pendingSince;
    const submittedAt = wakeSubmittedAt;
    // Rows that were not in this wake (job results held behind a typed message) wait for the next one.
    pending = pending.filter((j) => !wakeIds.has(j.id));
    pendingSince = pending.length ? now() : 0;
    for (const item of items) if (!item.wakeLine) rememberWakeId(wakeDelivered, item.id);
    prompt.cancel(); // a visible turn owns the composer now; no stray Enter retry
    resetWake();
    wakesSinceCompact += 1;
    // contextTokens and the cache-read total let the trace show tokens per wake.
    try { onWake({ state: 'delivered', contextTokens, cacheRead: opusMeter ? opusMeter.cacheRead : null, jobs: items.map((j) => j.id), queuedAt: new Date(queuedAt).toISOString(), submittedAt: new Date(submittedAt).toISOString(), at: new Date(now()).toISOString() }); } catch { /* best effort */ }
    emit();
  }

  function wakeTimeout() {
    wakeTimer = null;
    if (!wakeSubmitting) return;
    wakeSubmitting = false;
    // The helper already typed the message and sent Enter twice (one retry). If
    // the unchanged draft is still visible, keep the submitter alive so a real
    // Enter or the header's Re-send can recover it without typing the message
    // again. Never report delivery on the strength of a repaint.
    wakeStalled = !!(wakeMessage && lastScreen && composerHasUnchangedDraft(lastScreen, wakeMessage));
    if (!wakeStalled) prompt.cancel();
    try { onWake({ state: 'unconfirmed', jobs: pending.map((j) => j.id), attempt: wakeAttempts, at: new Date(now()).toISOString() }); } catch { /* best effort */ }
    emit(); // the results stay queued; the UI shows "results waiting"
  }

  // Manual recovery for a wake whose draft is still in the composer. This uses
  // the same split submitter (and its Enter) rather than a second submit path.
  function resendWake() {
    if (!wake || !pending.length || !wakeStalled) return info();
    const draftVisible = !!(wakeMessage && lastScreen && composerHasUnchangedDraft(lastScreen, wakeMessage));
    wakeStalled = false;
    if (!draftVisible) {
      prompt.cancel();
      wakeAttempts = 0;
      flushWake();
      return info();
    }
    wakeSubmitting = true;
    wakeSubmittedAt = now();
    clearWakeTimer();
    wakeTimer = setStartupTimer(wakeTimeout, WAKE_CONFIRM_MS);
    if (wakeTimer && wakeTimer.unref) wakeTimer.unref();
    try { onWake({ state: 'submitted', jobs: pending.map((j) => j.id), attempt: wakeAttempts, manual: true, at: new Date(now()).toISOString() }); } catch { /* status is best effort */ }
    emit();
    if (!prompt.retry()) {
      wakeSubmitting = false;
      wakeStalled = true;
      clearWakeTimer();
      emit();
    }
    return info();
  }

  // One concise message per batch of finished jobs, typed only into an idle,
  // empty composer. A silent long-running shell command is not an idle prompt.
  function flushWake() {
    // Chat messages the user typed go through with wake off; app notes and job reports do not.
    if (!wake) pending = pending.filter((j) => j.user);
    if (!pending.length) { pendingSince = 0; resetWake(); return; }
    if (wakeSubmitting || prompt.active()) return;
    // Every wake re-reads Cortex's whole context (about 180k tokens on 12 Nov, when
    // results 8 to 20 s apart woke it 3 times). While other jobs still run, hold
    // results briefly so one turn reads them together. Lines from the user never wait.
    const held = now() - pendingSince;
    if (running > 0 && held < WAKE_GATHER_MS && pending.every((j) => !j.wakeLine)) {
      if (!gatherTimer) { gatherTimer = setStartupTimer(() => { gatherTimer = null; flushWake(); emit(); }, WAKE_GATHER_MS - held); if (gatherTimer && gatherTimer.unref) gatherTimer.unref(); }
      return;
    }
    // A worker coming back is not worth a wake of its own while jobs run: the next result carries it
    // (30 Nov: two "zai is available again" wakes mid-run, each re-reading about 140k tokens).
    if (onlyHeld()) return;
    if (wakeAttempts >= WAKE_ATTEMPTS) return; // both attempts unconfirmed: stay queued, no loop
    if (!paneIdle()) return;
    // The user's own lines go alone, typed as written: bundled with job results they reached Cortex
    // as "[cortex] … | <their text>", an app line. Job results follow in the next wake.
    const users = pending.filter((j) => j.user);
    const items = users.length ? users : [...pending];
    wakeIds = new Set(items.map((j) => j.id));
    wakeAttempts += 1;
    wakeSubmitting = true;
    wakeSubmittedAt = now();
    clearWakeTimer();
    // Summaries come first: on 27 Nov seven took 6 s, so the 10 s confirm window had 4 s left
    // after Enter and both attempts were unconfirmed. This timer only covers the summaries.
    wakeTimer = setStartupTimer(wakeTimeout, WAKE_CONFIRM_MS + WAKE_SUMMARY_WAIT_MS);
    if (wakeTimer && wakeTimer.unref) wakeTimer.unref();
    try { onWake({ state: 'submitted', jobs: items.map((j) => j.id), attempt: wakeAttempts, at: new Date(now()).toISOString() }); } catch { /* best effort */ }
    emit();
    const render = (rows) => {
      if ((!wake && !pending.every((j) => j.user)) || !wakeSubmitting || !pending.length) return;
      // The composer may have gone busy while summaries were awaited.
      if (!paneIdle()) { wakeSubmitting = false; clearWakeTimer(); emit(); return; }
      const lines = rows.map((j) => {
        if (j.wakeLine) return j.wakeLine;
        // Cut on a word: "start the job in ." and "Build\pac." reached Cortex cut mid-word (12 Nov).
        const full = String(j.summary || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
        const cut = full.slice(0, WAKE_SUMMARY_MAX);
        const summary = full.length <= WAKE_SUMMARY_MAX ? full : `${(cut.lastIndexOf(' ') > WAKE_SUMMARY_MAX * 0.6 ? cut.slice(0, cut.lastIndexOf(' ')) : cut).replace(/[\s,;:.-]+$/, '')} (cut)`;
        return `job ${j.id} (${j.worker}) ${j.state}${summary ? `: ${summary}` : ''}${wakeDetails(j)}`;
      });
      const hasResults = rows.some((j) => !j.wakeLine);
      // Free seats each wake: peak parallel work was 2 of 3 Freebuff seats (10 Nov).
      let seats = '';
      try { seats = hasResults && typeof seatsLine === 'function' ? String(seatsLine() || '') : ''; } catch { /* best effort */ }
      // Only the user's own chat text: typed as they wrote it, so the transcript shows it as theirs.
      wakeMessage = rows.every((j) => j.user) ? lines.join(' ') : `[cortex] ${lines.join(' | ')}${hasResults ? '. Call job_result only to review the work or when a job failed, then continue.' : ''}${seats ? ` ${seats}` : ''}`;
      wakeSubmittedAt = now();
      clearWakeTimer();
      wakeTimer = setStartupTimer(wakeTimeout, WAKE_CONFIRM_MS);
      if (wakeTimer && wakeTimer.unref) wakeTimer.unref();
      prompt.send(wakeMessage);
      // 3.1.6 chat v2: the chat's bubble moves queued -> typed; its 2-minute "not delivered" timer starts here.
      for (const j of rows) if (j.user && !typedLines.has(j.id)) { typedLines.add(j.id); if (typedLines.size > 200) typedLines.delete(typedLines.values().next().value); delivery(j.id, 'typed'); }
    };
    if (typeof summarize !== 'function') { render(items); return; }
    void Promise.all(items.map(async (j) => {
      let summary = j.summary;
      try { summary = String(await summarize(j)).replace(/\s+/g, ' ').trim().slice(0, 1200) || summary; } catch { /* keep worker summary */ }
      if (j.wakeLine) return j;
      return { ...j, summary };
    })).then(render).catch(() => render(items));
  }

  function maybeAuto() {
    const target = suggest();
    const back = target === 'claude' && !isClaude(engine) && lastSwitch && lastSwitch.why === 'limit reached';
    if (auto && target && ((FORWARD[engine] || []).includes(target) || back) && headroom(target) > 0 && quiet() >= IDLE_MS) {
      const from = engine;
      try {
        const why = back ? 'Claude window reset' : engine === 'copilot' ? 'Copilot credits' : textHit ? 'limit reached' : weekFull() ? 'weekly limit' : engine === 'claude-fable' ? 'Fable share of the week' : 'weekly soft limit';
        setEngine(target);
        lastSwitch = { from, to: target, why, at: now() };
        void Promise.resolve(notify({ kind: 'info', message: back ? `Claude's 5-hour window has reset: Cortex is back on ${ENGINE_MODEL[target]}.` : `${ENGINE_MODEL[from]} ${why === 'Fable share of the week' ? 'has used its share of the week' : 'limit reached'}: Cortex switched to ${ENGINE_MODEL[target]}.` })).catch(() => {});
      } catch (e) {
        void Promise.resolve(notify({ kind: 'info', message: String(e && e.message ? e.message : e).slice(0, 300) })).catch(() => {});
      }
    }
    flushWake();
    emit();
  }

  function resendInstructions() {
    if (startup === 'ready' && !startupUnconfirmed) return info();
    clearStartup();
    startup = 'starting';
    startupConfirmed = false;
    startupUnconfirmed = true;
    startupEvidence = null;
    startupDetail = null;
    startupIdle = false;
    startupStartedAt = 0;
    startupWorking = false;
    startupWorked = false;
    emit();
    try { resendHandshake(); } catch { /* pane may be gone; the button remains */ }
    return info();
  }

  return {
    info,
    setEngine,
    beginStartup,
    startupBlocked,
    handshakeSubmitted,
    handshakeAccepted,
    handshakeUncertain,
    resendHandshake: resendInstructions,
    // Seed the bookkeeping after a restart. Restored finished jobs never create
    // a wake; a result that was already read is remembered as reviewed so a
    // later emit cannot put it back in the queue.
    hydrateJobs(list) {
      for (const job of Array.isArray(list) ? list : []) {
        if (!job || job.worker === ADVISOR || !FINAL.has(job.state)) continue;
        if (Number.isFinite(job.resultReadAt)) { rememberWakeId(wakeReviewed, job.id); wakeDelivered.delete(job.id); }
        else rememberWakeId(wakeDelivered, job.id);
      }
      emit();
      return info();
    },
    onJob(job) {
      if (!wake || !job || job.worker === ADVISOR || !FINAL.has(job.state)) return;
      const id = job.id;
      // markRead emits the same job again with resultReadAt. That update ends
      // the review, not starts a new wake: a read result can never be queued.
      if (Number.isFinite(job.resultReadAt)) {
        rememberWakeId(wakeReviewed, id);
        wakeDelivered.delete(id);
        const before = pending.length;
        pending = pending.filter((j) => j.id !== id);
        if (pending.length !== before) {
          if (!pending.length) { pendingSince = 0; resetWake(); clearWakeTimer(); prompt.cancel(); }
          emit();
        }
        return;
      }
      // The runner emits on every state change and markRead; a finished job that
      // is already queued, delivered or reviewed must not be queued again.
      if (wakeReviewed.has(id) || wakeDelivered.has(id) || pending.some((j) => j.id === id)) return;
      const summary = String(job.summary || job.error || job.lastLine || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
      const first = pending.length === 0;
      pending.push({ id, worker: job.worker, state: reportedProblem(job) || job.state, summary, task: job.task,
        files: job.changedFiles, blockers: job.report && job.report.blockers, outOfScope: job.outOfScope });
      if (first) {
        wakeAttempts = 0; // a new result re-arms the two submission attempts
        pendingSince = now();
        try { onWake({ state: 'queued', job: job.id, worker: job.worker, at: new Date(now()).toISOString() }); } catch { /* best effort */ }
      }
      if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
      flushWake();
      emit();
    },
    setCortexDown(flag) { const next = !!flag; if (next !== cortexDown) { cortexDown = next; emit(); } },
    // A null reading (no call since the newest compaction yet) keeps the last floor: it is mostly fixed overhead.
    setContextFloor(n) { if (Number.isFinite(n)) contextFloor = n; },
    setContextTokens(n) { const next = Number.isFinite(n) ? n : null; if (next !== contextTokens) { contextTokens = next; emit(); } maybeCompact(); },
    setOpusMeter(m) { const seen = (m && m.model) || null; if (seen !== sessionModel) { sessionModel = seen; emit(); } const subs = m && Array.isArray(m.subagents) ? m.subagents : []; if (JSON.stringify(subs) !== JSON.stringify(subagents)) { subagents = subs; emit(); } const next = m && Number.isFinite(m.calls) ? { calls: m.calls, cacheRead: m.cacheRead || 0 } : null; if (JSON.stringify(next) !== JSON.stringify(opusMeter)) { opusMeter = next; emit(); } },
    freshSession,
    setCompact(v) { compact = v === true; persist(); emit(); return info(); },
    // A line for Cortex that is not a job result, delivered like one. False when wake is off.
    // 3.1.6 chat v2: a user line returns { id } and reports chat:delivery queued, then typed.
    queueLine(line, { user = false } = {}) {
      if (!wake && !user) return false;
      // The CLI submits on a newline, so a multi-line chat message is typed as one line.
      if (user) line = String(line).replace(/\s*\n\s*/g, ' ').trim();
      if (!pending.length) { wakeAttempts = 0; pendingSince = now(); }
      const id = `line:${now()}:${lineSeq++}`;
      pending.push({ id, worker: 'cortex', state: 'note', summary: line, wakeLine: line, ...(user ? { user: true } : {}) });
      if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
      if (user) delivery(id, 'queued');
      flushWake();
      emit();
      return user ? { id } : true;
    },
    /** Takes a chat line back while it is still queued; once typed into the CLI it cannot be. */
    cancelLine(id) {
      const row = pending.find((j) => j.id === id && j.user);
      if (!row) return { error: typedLines.has(id) ? 'already typed into the CLI' : 'no such queued message' };
      if (typedLines.has(id) || (wakeSubmitting && wakeIds.has(id))) return { error: 'already being typed into the CLI' };
      pending = pending.filter((j) => j !== row);
      if (!pending.length) { pendingSince = 0; resetWake(); clearWakeTimer(); }
      emit();
      return { ok: true };
    },
    // A rate-limit cooldown that ends is queued like a result, so one wake can carry both.
    onWorkerAvailable(worker) {
      if (!wake || !worker || worker === ADVISOR) return info();
      const first = pending.length === 0;
      pending.push({ id: `available:${worker}:${now()}`, worker, state: 'available', summary: `${worker} is available again`, wakeLine: `${worker} is available again` });
      if (first) {
        wakeAttempts = 0;
        pendingSince = now();
        try { onWake({ state: 'queued', available: worker, at: new Date(now()).toISOString() }); } catch { /* best effort */ }
      }
      if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
      flushWake();
      emit();
      return info();
    },
    // called on every runner update: drives the resting badge and delivers queued reports once the pane is free
    onJobs(list) {
      const live = (list || []).filter((j) => j && j.state === 'running');
      const n = live.length;
      newestRunningAt = live.reduce((m, j) => Math.max(m, Number.isFinite(j.startedAt) ? j.startedAt : Infinity), 0);
      if (n !== running) {
        if (n === 0 && pending.length) pendingSince = now();
        running = n; emit();
      }
      maybeAuto();
    },
    setAuto(v) { auto = v === true; persist(); emit(); return info(); },
    setWake(v) { wake = v === true; if (!wake) { pending = []; resetWake(); prompt.cancel(); } persist(); emit(); return info(); },
    interruptWake() {
      if (!wake || !pending.length || onlyHeld() || paneIdle()) return info();
      try { write('\x03'); } catch { /* pane gone */ }
      try { onWake({ state: 'interrupted', jobs: pending.map((j) => j.id), at: new Date(now()).toISOString() }); } catch { /* best effort */ }
      void Promise.resolve(notify({ kind: 'info', message: 'Interrupted Cortex to deliver queued worker results.' })).catch(() => {});
      emit();
      return info();
    },
    resendWake,
    promptFailed(detail) {
      if (startupConfirmed || startupAccepted) return info();
      startup = 'error';
      startupUnconfirmed = false;
      startupEvidence = null;
      startupDetail = String(detail || 'prompt not submitted');
      startupIdle = false;
      startupStartedAt = 0;
      startupWorking = false;
      clearStartup();
      emit();
      return info();
    },
    dismiss() { dismissedFor = rawSuggest(); emit(); return info(); },
    onSnapshot(s) {
      if (!s || !s.data) return;
      const wins = (s.data && s.data.windows) || [];
      if (s.source === 'claude-pane-usage' || s.source === 'claude-usage') {
        const w = wins.find((x) => /week/i.test(x.label || '') && Number.isFinite(x.percentUsed));
        const sw = wins.find((x) => /session|5-hour/i.test(x.label || '') && Number.isFinite(x.percentUsed));
        if (sw) sessionPct = sw.percentUsed;
        // The limit text was a 5-hour hit and the window has since reset: forget it. Staying on Claude
        // with auto off, the flag used to stick, so Copilot stayed suggested at 14% used (12 Nov).
        // A hit at a low 5-hour reading is a weekly or Opus limit and stays until the engine changes.
        if (textHit && textHitPct !== null && textHitPct >= 80 && sessionPct !== null && sessionPct < CLAUDE_BACK_PCT) { textHit = false; textHitPct = null; dismissedFor = null; }
        if (!w) return;
        weekPct = w.percentUsed;
        readingAt.claude = Number.isFinite(s.at) ? s.at : now();
      } else if (s.source === 'codex-usage') {
        const w = wins.filter((x) => Number.isFinite(x.percentUsed)).sort((a, b) => b.percentUsed - a.percentUsed)[0];
        if (!w) return;
        codexPct = w.percentUsed;
        readingAt.codex = Number.isFinite(s.at) ? s.at : now();
      } else if (s.source === 'copilot-usage') {
        const w = wins.find((x) => Number.isFinite(x.percentUsed));
        if (!w) return;
        copilotPct = w.percentUsed;
        readingAt.copilot = Number.isFinite(s.at) ? s.at : now();
      } else if (s.source === 'freebuff-usage') {
        const w = wins.find((x) => Number.isFinite(x.used) && Number.isFinite(x.limit) && x.limit > 0);
        if (!w) return;
        freebuffPct = Math.min(100, Math.max(0, ((w.limit - w.used) / w.limit) * 100));
        readingAt.freebuff = Number.isFinite(s.at) ? s.at : now();
      } else return;
      if (weekFull() && isClaude(engine)) weekFullSeen = true;
      if (!rawSuggest()) dismissedFor = null; // a reset clears an old dismissal
      maybeAuto();
    },
    // Readiness comes only from the rendered screen (cortex-screen), never from
    // the raw stream: cursor escapes glue "Cortex ready" to the next message.
    onScreenData(paneId, screen) {
      if (paneId !== ADVISOR || !screen) return;
      lastScreen = screen;
      if (startup === 'starting' || startup === 'retrying' || startup === 'blocked' || startup === 'error'
        || startup === 'initialising' || startup === 'uncertain') {
        if (hasStartupWork(screen.text) || screen.busy) { startupWorking = true; startupWorked = true; }
        if (screen.idle) startupIdle = true;
        if (hasCortexReady((screen.lines || []).join('\n'))) { markReady('confirmation'); return; }
        // A submitted prompt (handshake or the user's own turn) may have run and
        // returned without a "Cortex ready" line. An idle composer after visible
        // work is READY, but never claim the handshake was confirmed.
        if (startupWorked && screen.idle && !screen.busy) {
          markReady('idle-prompt', true);
          return;
        }
        // A retry may land on an already-ready composer before it has painted
        // any work. Treat that composer as READY (unconfirmed), not SWITCHING.
        if (startup === 'retrying' && startupIdle && screen.idle && !screen.busy) {
          markReady('idle-prompt', true);
          return;
        }
      }
      if ((wakeSubmitting || wakeStalled) && prompt.observeScreen(screen)) return;
      if (screen.idle) flushWake();
      else emit();
    },
    onPaneData(paneId, chunk) {
      if (paneId !== ADVISOR) return;
      lastOut = now();
      if (!cliUpdate) {
        const u = CLI_UPDATE_RE.exec(stripAnsi(chunk));
        if (u) { cliUpdate = u[1].trim(); emit(); }
      }
      // Raw output is not submission evidence. The rendered screen decides;
      // this keeps cursor repaints and an unchanged draft from cancelling the
      // separate Enter that is still pending.
      if (!isClaude(engine) || textHit || !limitHit(stripAnsi(chunk))) return;
      textHit = true;
      textHitPct = sessionPct;
      maybeAuto();
    },
    start() { if (!timer) { timer = setTimer(() => { try { maybeAuto(); } catch (e) { console.warn('cortex engine tick:', e && e.message); } }, TICK_MS); if (timer && timer.unref) timer.unref(); } },
    stop() { if (timer) { clearTimer(timer); timer = null; } if (emitTimer) { clearStartupTimer(emitTimer); emitTimer = null; } clearWakeTimer(); prompt.cancel(); },
  };
}

module.exports = {
  compactDue, compactThreshold, COMPACT_HEADROOM, wakeDetails, COMPACT_AT, COMPACT_FORCE_AT, COMPACT_WAKES_MIN,
  createCortexEngine, LIMIT_TEXT, limitHit, STARTUP_TIMEOUT_MS, STARTUP_ACTIVE_TIMEOUT_MS, STARTUP_RETRY_TIMEOUT_MS, STARTUP_MAX_MS, hasStartupWork,
  IDLE_MS, SOFT_PCT, WAKE_QUIET_MS, WAKE_BUSY_MS, WAKE_BLOCKED_MS, WAKE_STUCK_MS,
};
