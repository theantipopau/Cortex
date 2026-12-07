'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { hasCortexReady, hasIdlePrompt, normalizeLine } = require('../cortex-ready');
const {
  createCortexEngine, STARTUP_TIMEOUT_MS, STARTUP_ACTIVE_TIMEOUT_MS, hasStartupWork,
} = require('../cortex-engine');
const recorded = require('./fixtures/cortex/freebuff-recorded-trace.json');
const liveAccepted = require('./fixtures/cortex/live-2026-11-04T22-41-startup-accepted.json');

function harness() {
  const timers = [];
  const sent = [];
  const restarts = [];
  const clock = { t: 1000 };
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: (x) => restarts.push(x),
    send: (channel, payload) => sent.push([channel, payload]),
    notify: () => {}, now: () => clock.t, write: () => {},
    setTimer: () => 0, clearTimer: () => {},
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
  });
  const fire = () => { const fn = timers.shift(); assert.ok(fn, 'expected a readiness timer'); fn(); };
  return { e, timers, sent, restarts, clock, fire };
}

test('the recorded Freebuff prompt is idle evidence, while the handshake echo is not ready evidence', () => {
  assert.strictEqual(normalizeLine(recorded.promptAtRetry), 'Enter a coding task or / for comands');
  assert.strictEqual(hasCortexReady(recorded.promptBeforeHandshake), false);
  assert.strictEqual(hasCortexReady(recorded.promptAtRetry), false);
  assert.strictEqual(hasIdlePrompt(recorded.promptBeforeHandshake), true);
  assert.strictEqual(hasIdlePrompt(recorded.promptAtRetry), true);
  assert.strictEqual(hasCortexReady(recorded.handshakeEcho), false);
  assert.strictEqual(hasIdlePrompt(recorded.handshakeEcho), false);
  assert.strictEqual(hasStartupWork('Thinking…'), true);
  assert.strictEqual(hasStartupWork('running a tool'), true);
  assert.strictEqual(hasStartupWork('no output yet'), false);
});

test('the readiness clock starts on the submitted handshake, not on pane spawn', () => {
  const t = harness();
  t.e.beginStartup();
  assert.strictEqual(t.e.info().startup, 'starting');
  assert.strictEqual(t.timers.length, 0, 'pane spawn must not arm the clock');
  t.e.handshakeSubmitted();
  assert.strictEqual(t.timers.length, 1, 'the handshake Enter arms the clock');
  t.e.stop();
});

test('an unsent handshake in the composer retries once and errors only after the submitted-clock budget', () => {
  const stuck = `${recorded.promptAtRetry}\r\n${recorded.handshakeEcho}`;
  assert.strictEqual(hasIdlePrompt(stuck), false);

  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onPaneData('cortex', stuck);
  t.clock.t += STARTUP_TIMEOUT_MS;
  t.fire();
  assert.strictEqual(t.e.info().startup, 'retrying');
  assert.deepStrictEqual(t.restarts, ['freebuff']);
  assert.strictEqual(t.timers.length, 0, 'the retry clock waits for the retry handshake');
  t.e.handshakeSubmitted();
  t.clock.t += STARTUP_TIMEOUT_MS;
  t.fire();
  assert.strictEqual(t.e.info().startup, 'error');
  t.e.stop();
});

test('a decorated confirmation line reaches READY; the raw and boxed handshake echo never does', () => {
  assert.strictEqual(hasCortexReady(`${recorded.promptAtRetry}\r\n${recorded.derivedConfirmation}`), true);
  assert.strictEqual(hasCortexReady(`\u2502 ${recorded.handshakeEcho} \u2502`), false);
  assert.strictEqual(hasCortexReady('Read .cortex/CORTEX.md. Reply "Cortex ready" when done.'), false);

  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onScreenData('cortex', { lines: [recorded.derivedConfirmation], text: '', idle: false });
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupUnconfirmed, false);
  assert.strictEqual(t.e.info().startupEvidence, 'confirmation');
  assert.strictEqual(t.e.info().startupDetail, null);
  t.e.stop();
});

test('raw pane output alone never confirms readiness', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onPaneData('cortex', `${recorded.promptAtRetry}\r\n${recorded.derivedConfirmation}`);
  assert.strictEqual(t.e.info().startup, 'starting');
  t.e.stop();
});

test('the recorded prompt without a reply becomes READY (unconfirmed) at the timeout', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onScreenData('cortex', { lines: [], text: '', idle: true });
  t.clock.t += STARTUP_TIMEOUT_MS;
  t.fire();
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupUnconfirmed, true);
  assert.strictEqual(t.e.info().startupEvidence, 'idle-prompt');
  assert.deepStrictEqual(t.restarts, []);
  t.e.stop();
});

test('an idle composer painted after the retry becomes READY (unconfirmed) without waiting the full retry budget', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onScreenData('cortex', { lines: [], text: '', idle: false });
  t.clock.t += STARTUP_TIMEOUT_MS;
  t.fire();
  assert.strictEqual(t.e.info().startup, 'retrying');
  t.e.handshakeSubmitted();
  t.e.onScreenData('cortex', { lines: [], text: '', idle: true });
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupUnconfirmed, true);
  assert.strictEqual(t.e.info().startupEvidence, 'idle-prompt');
  t.e.stop();
});

test('a late reply after 120 s of Thinking becomes READY, not ERROR', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onScreenData('cortex', { lines: [], text: recorded.lateReply.thinking, idle: false });
  assert.strictEqual(t.e.info().startup, 'starting');

  t.clock.t += 60000;
  t.fire();
  assert.strictEqual(t.e.info().startup, 'starting', 'visible work extends the silent budget');
  assert.deepStrictEqual(t.restarts, []);

  t.clock.t += 60000;
  t.e.onScreenData('cortex', { lines: [recorded.lateReply.confirmation], text: '', idle: false });
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupUnconfirmed, false);
  assert.strictEqual(t.e.info().startupEvidence, 'confirmation');
  assert.strictEqual(t.e.info().startupDetail, null);
  assert.deepStrictEqual(t.restarts, []);
  t.e.stop();
});

test('a late prompt failure after confirmation is ignored', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.onScreenData('cortex', { lines: [recorded.derivedConfirmation], text: '', idle: false });
  assert.strictEqual(t.e.info().startup, 'ready');
  const before = t.sent.length;
  t.e.promptFailed('prompt not submitted');
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupDetail, null);
  assert.strictEqual(t.sent.length, before, 'no error event is emitted');
  t.e.stop();
});

test('a confirmation arriving after ERROR clears the error and returns to READY', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.promptFailed('prompt not submitted');
  assert.strictEqual(t.e.info().startup, 'error');
  t.e.onScreenData('cortex', { lines: [recorded.derivedConfirmation], text: '', idle: false });
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupDetail, null);
  assert.strictEqual(t.e.info().startupEvidence, 'confirmation');
  t.e.stop();
});

test('accepted submission reports a confirmation timeout, not a prompt failure, and a late confirmation recovers', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.handshakeAccepted('accepted-message');
  assert.strictEqual(t.e.info().startup, 'initialising');
  assert.strictEqual(t.e.info().startupAccepted, true);
  assert.strictEqual(t.e.info().startupDetail, 'Initialising Cortex');

  t.clock.t += STARTUP_TIMEOUT_MS;
  t.fire();
  assert.strictEqual(t.e.info().startup, 'error');
  assert.strictEqual(t.e.info().startupDetail, 'Cortex confirmation timed out');
  assert.deepStrictEqual(t.restarts, [], 'an accepted submission must not restart the pane');

  t.e.onScreenData('cortex', { lines: [recorded.derivedConfirmation], text: '', idle: false });
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupEvidence, 'confirmation');
  assert.strictEqual(t.e.info().startupDetail, null);
  t.e.stop();
});

test('the live 22:41 sequence stays INITIALISING at 11 s and reaches READY at the 28 s confirmation', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.handshakeSubmitted();
  t.e.handshakeAccepted('accepted-message');

  t.clock.t += 11000;
  t.e.onScreenData('cortex', liveAccepted.screens.atElevenSeconds);
  assert.strictEqual(t.e.info().startup, 'initialising');
  assert.strictEqual(t.e.info().startupDetail, 'Initialising Cortex');
  assert.strictEqual(t.e.info().startupAccepted, true);
  assert.deepStrictEqual(t.restarts, []);

  t.clock.t += 17000;
  t.e.onScreenData('cortex', liveAccepted.screens.confirmation);
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupEvidence, 'confirmation');
  assert.strictEqual(t.e.info().startupDetail, null);
  assert.deepStrictEqual(t.restarts, []);
  t.e.stop();
});

test('a bounded blocked startup is recoverable and a later submission resumes the readiness clock', () => {
  const t = harness();
  t.e.beginStartup();
  t.e.startupBlocked('composer not detected');
  assert.strictEqual(t.e.info().startup, 'blocked');
  assert.strictEqual(t.e.info().startupDetail, 'composer not detected');
  assert.strictEqual(t.timers.length, 0, 'a blocked startup has no readiness clock yet');

  t.e.handshakeSubmitted();
  assert.strictEqual(t.e.info().startup, 'starting');
  assert.strictEqual(t.e.info().startupDetail, null);
  assert.strictEqual(t.timers.length, 1, 'submitting after recovery arms the readiness clock');

  t.e.onScreenData('cortex', { lines: [recorded.derivedConfirmation], text: '', idle: false });
  assert.strictEqual(t.e.info().startup, 'ready');
  assert.strictEqual(t.e.info().startupEvidence, 'confirmation');
  t.e.stop();
});

test('the active-work ceiling is 180 seconds and the silent budget is 60 seconds', () => {
  assert.strictEqual(STARTUP_TIMEOUT_MS, 60000);
  assert.strictEqual(STARTUP_ACTIVE_TIMEOUT_MS, 180000);
});