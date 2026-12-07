'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'assets', 'phone', 'app.js')).href);

const needs = {
  attention: [{ id: 'a1', title: 'Disk <b>full</b>', detail: 'C: 98%', severity: 'critical', state: 'active' }],
  decisions: [{ id: 'D-12', question: 'Start run?', options: [{ id: 'go', label: 'Start run' }, { id: 'wait', label: 'Wait' }], recommended: 'go', blocking: true }],
  running: [{ id: 'j1', worker: 'codex', task: 'Port X', startedAt: 1 }],
};

test('renderChat escapes every message', async () => {
  const { renderChat } = await load();
  const html = renderChat([{ role: 'user', text: '<script>alert(1)</script>' }, { role: 'cortex', text: 'ok & <img src=x onerror=1>' }, { role: 'tool', label: '<i>Read</i>' }]);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<i>'));
  assert.match(html, /&lt;script&gt;/);
});

test('needsBadge counts open matters and decisions', async () => {
  const { needsBadge } = await load();
  assert.strictEqual(needsBadge(needs), 2);
  assert.strictEqual(needsBadge(null), 0);
  assert.strictEqual(needsBadge({ attention: [{ id: 'x', state: 'acknowledged' }], decisions: [] }), 0);
});

test('renderNeeds shows Acknowledge on matters and one button per option with the recommended one marked', async () => {
  const { renderNeeds } = await load();
  const html = renderNeeds(needs);
  assert.match(html, /data-ack="a1"[^>]*>Acknowledge</);
  assert.strictEqual((html.match(/data-decide="D-12"/g) || []).length, 2);
  assert.match(html, /data-option="go"[^>]*class="[^"]*recommended/);
  assert.doesNotMatch(html, /data-option="wait"[^>]*class="[^"]*recommended/);
  assert.ok(!html.includes('<b>full'), 'titles escaped');
  assert.match(html, /Working now/);
  const ro = renderNeeds(needs, { readOnly: true });
  assert.ok(!/data-ack|data-decide/.test(ro), 'offline copy has no buttons');
});

test('renderJobs lists state, worker and summary, escaped', async () => {
  const { renderJobs } = await load();
  const html = renderJobs([{ id: 'j1', worker: 'codex', state: 'done', task: 'T <x>', summary: 'did it', startedAt: 1, endedAt: 2 }]);
  assert.match(html, /codex/);
  assert.match(html, /done/);
  assert.match(html, /did it/);
  assert.ok(!html.includes('<x>'));
});
