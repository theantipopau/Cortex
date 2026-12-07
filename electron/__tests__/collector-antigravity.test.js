'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { antigravity, GENERIC_ERROR } = require('../collectors/antigravity.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeDb(root, rows, extraCol = false) {
  const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT,
    step_count INTEGER, last_modified_time INTEGER, workspace_uris TEXT, status TEXT, source TEXT,
    project_id TEXT, agent_name TEXT${extraCol ? ', surprise TEXT' : ''})`);
  const ins = db.prepare(`INSERT INTO conversation_summaries (conversation_id,title,preview,step_count,last_modified_time,workspace_uris,status,agent_name)
    VALUES (?,?,?,?,?,?,?,?)`);
  for (const r of rows) ins.run(r.id, r.title, r.preview ?? 'p', r.steps ?? 1, r.t, r.ws ?? null, r.status ?? 'idle', r.agent ?? 'main');
  db.close();
}
const now = Date.now();
const yesterday = now - 36 * 3600e3;

async function collect(root, opts, ms = 50) {
  const snaps = [];
  const stop = await antigravity(root, { intervalMs: 20, ...opts }).start((s) => snaps.push(s));
  await wait(ms);
  stop();
  return snaps;
}

test('maps fixture, hides preview, sorts, odd chars', async () => {
  const root = tmp();
  makeDb(root, [
    { id: 'a', title: 'Fix "quotes" – ünï 🚀', preview: 'PREVIEW-SENTINEL', t: now - 1000, ws: 'file:///c%3A/Work/my%20proj' },
    { id: 'b', title: 'old', t: yesterday, ws: '["file:///home/u/other"]' },
  ]);
  const snaps = await collect(root);
  const s = snaps[0];
  assert.equal(s.source, 'antigravity');
  assert.equal(s.health, 'ok');
  assert.equal(s.data.conversationsToday, 1);
  assert.deepEqual(s.data.sessions.map((x) => x.id), ['a', 'b']);
  assert.equal(s.data.sessions[0].title, 'Fix "quotes" – ünï 🚀');
  assert.equal(s.data.sessions[0].project, 'my proj');
  assert.equal(s.data.sessions[1].project, 'other');
  assert.equal(s.data.sessions[0].lastActivity, new Date(now - 1000).toISOString());
  for (const x of snaps) assert.ok(!JSON.stringify(x).includes('PREVIEW-SENTINEL'));
});

test('tolerates extra columns; truncates title to 80', async () => {
  const root = tmp();
  makeDb(root, [{ id: 'a', title: 'x'.repeat(200), t: now }], true);
  const [s] = await collect(root);
  assert.equal(s.data.sessions[0].title.length, 80);
});

test('missing root / missing db -> no-data', async () => {
  const [a] = await collect(path.join(tmp(), 'nope'));
  assert.equal(a.health, 'no-data');
  const [b] = await collect(tmp());
  assert.equal(b.health, 'no-data');
});

test('corrupt db -> no throw, generic error', async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'conversation_summaries.db'), 'this is not sqlite '.repeat(200));
  const [s] = await collect(root);
  assert.ok(['degraded', 'no-data'].includes(s.health));
  assert.equal(s.data.error, GENERIC_ERROR);
});

test('no re-emit when unchanged; no emit after stop', async () => {
  const root = tmp();
  makeDb(root, [{ id: 'a', title: 't', t: now }]);
  const snaps = [];
  const stop = await antigravity(root, { intervalMs: 10 }).start((s) => snaps.push(s));
  await wait(100);
  assert.equal(snaps.length, 1);
  stop();
  fs.rmSync(path.join(root, 'conversation_summaries.db'));
  await wait(50);
  assert.equal(snaps.length, 1);
});

test('throwing emit does not crash', async () => {
  const root = tmp();
  makeDb(root, [{ id: 'a', title: 't', t: now }]);
  const stop = await antigravity(root, { intervalMs: 10 }).start(() => { throw new Error('x'); });
  await wait(40);
  stop();
});

test('real production formats', async () => {
  const root = tmp();
  const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT,
    step_count INTEGER, last_modified_time TEXT, workspace_uris TEXT, status TEXT, source TEXT,
    project_id TEXT, agent_name TEXT)`);
  const ins = db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run('r1', 't', 'PREVIEW-SENTINEL', 3, '2026-11-01 03:03:27.6502212+00:00', '["file:///C:/Users/alice"]', 'CASCADE_RUN_STATUS_IDLE', '', 'default-cli-project', '');
  ins.run('r2', 't', 'p', 1, '2026-10-01 00:00:00.0000000+00:00', '["file:///C:/Users/alice/My%20Project"]', 'CASCADE_RUN_STATUS_IDLE', '', 'default-cli-project', '');
  db.close();
  const [s] = await collect(root);
  const a = s.data.sessions.find((x) => x.id === 'r1');
  assert.equal(a.lastActivity, '2026-11-01T03:03:27.650Z');
  assert.equal(a.project, 'alice');
  assert.equal(s.data.sessions.find((x) => x.id === 'r2').project, 'My Project');
});

test('conversationsToday local-midnight boundary', async () => {
  const root = tmp();
  const mid = new Date(2026, 5, 15, 0, 0).getTime();
  makeDb(root, [
    { id: 'before', title: 't', t: mid - 60e3 },
    { id: 'after', title: 't', t: mid + 60e3 },
  ]);
  const [s] = await collect(root, { now: () => new Date(2026, 5, 15, 12, 0).getTime() });
  assert.equal(s.data.conversationsToday, 1);
});

test('db turning to garbage after ok poll -> degraded, same sessions', async () => {
  const root = tmp();
  makeDb(root, [{ id: 'a', title: 't', t: now }]);
  const snaps = [];
  const stop = await antigravity(root, { intervalMs: 10 }).start((s) => snaps.push(s));
  await wait(30);
  fs.writeFileSync(path.join(root, 'conversation_summaries.db'), 'garbage '.repeat(500));
  await wait(80);
  stop();
  assert.equal(snaps[0].health, 'ok');
  const d = snaps[snaps.length - 1];
  assert.equal(d.health, 'degraded');
  assert.deepEqual(d.data.sessions, snaps[0].data.sessions);
  assert.equal(d.data.error, GENERIC_ERROR);
});
