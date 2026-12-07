'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { classifyStartupScreen, stableInputKey } = require('../cortex-startup');
const live = require('./fixtures/cortex/live-2026-11-04T22-10-startup.json');

test('the recorded live welcome/training panel is static chrome over a ready composer', () => {
  const state = classifyStartupScreen(live.startupScreen);
  assert.strictEqual(state.state, 'ready');
  assert.strictEqual(state.composer, true);
});

test('a changing ad or clock outside the composer does not change the input key', () => {
  assert.strictEqual(stableInputKey(live.startupScreen), stableInputKey(live.adChangedScreen));
  assert.notDeepStrictEqual(live.startupScreen.lines, live.adChangedScreen.lines);
});

test('a repository trust confirmation blocks even when the composer is visible', () => {
  const view = { ...live.startupScreen, lines: [...live.startupScreen.lines, 'Do you trust the files in this folder?'] };
  assert.deepStrictEqual(classifyStartupScreen(view), {
    state: 'blocked', reason: 'repository trust confirmation', composer: true,
  });
});

test('a login-required screen blocks even when the composer is visible', () => {
  const view = { ...live.startupScreen, lines: ['Sign in to continue'] };
  assert.strictEqual(classifyStartupScreen(view).state, 'blocked');
  assert.match(classifyStartupScreen(view).reason, /authentication/);
});

test('an active turn blocks submission', () => {
  const view = { ...live.startupScreen, busy: true, idle: false };
  assert.strictEqual(classifyStartupScreen(view).state, 'blocked');
  assert.match(classifyStartupScreen(view).reason, /active/);
});

test('a non-empty composer is a draft, not a ready input', () => {
  const view = { ...live.startupScreen, composer: 'my own task', empty: false, idle: false };
  assert.strictEqual(classifyStartupScreen(view).state, 'draft');
});

test('a missing composer is unknown unless a loading/connecting state explains it', () => {
  const blank = { lines: [], text: '', composer: '', composerStart: -1, idle: false, busy: false, empty: false };
  assert.deepStrictEqual(classifyStartupScreen(blank), {
    state: 'unknown', reason: 'composer not detected', composer: false,
  });
  const loading = { ...blank, lines: ['Connecting to Freebuff…'], text: 'Connecting to Freebuff…' };
  assert.strictEqual(classifyStartupScreen(loading).state, 'blocked');
  assert.match(classifyStartupScreen(loading).reason, /connecting or loading/);
});
