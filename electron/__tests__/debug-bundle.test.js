'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDebugBundle, redact } = require('../debug-bundle');

const SAVED = 'my-saved-gateway-token-0123';

test('redact removes saved secrets by value, key shapes, emails and the Windows user folder', () => {
  const t = redact(`key sk-ant-api03-abcdefghijklmnop ${SAVED} Bearer abcdefghijklmnop gsk_${'x'.repeat(24)} a@b.co C:\\Users\\sam\\proj C:\\\\Users\\\\sam\\\\x`, [SAVED]);
  assert.ok(!t.includes('sk-ant-api03'));
  assert.ok(!t.includes(SAVED));
  assert.ok(!t.includes('abcdefghijklmnop'));
  assert.ok(!t.includes('gsk_'));
  assert.ok(!t.includes('a@b.co'));
  assert.ok(!/sam/.test(t), t);
});

test('the bundle has health, jobs without task text, the log tail, and no secrets; clearing keeps the live log', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dbg-'));
  const logs = path.join(data, 'cortex-logs');
  fs.mkdirSync(logs);
  fs.writeFileSync(path.join(logs, 'cortex-old.jsonl'), 'old\n');
  fs.writeFileSync(path.join(logs, 'cortex-live.jsonl'), `{"data":"token ${SAVED}"}\n`);
  fs.utimesSync(path.join(logs, 'cortex-old.jsonl'), 1000, 1000);
  fs.writeFileSync(path.join(data, 'job-journal.json'), JSON.stringify([{ id: 'a1', worker: 'freebuff', state: 'done', task: 'SECRET PROJECT PLAN' }]));
  const b = createDebugBundle({ dataDir: data, logsDir: logs, secrets: () => [SAVED], health: async () => ({ workers: { freebuff: 'ready' } }), currentLog: () => path.join(logs, 'cortex-live.jsonl'), version: '3.0.0' });
  const text = await b.build();
  assert.match(text, /version 3\.0\.0/);
  assert.match(text, /"freebuff": "ready"/);
  assert.match(text, /"id": "a1"/);
  assert.ok(!text.includes('SECRET PROJECT PLAN'));
  assert.ok(!text.includes(SAVED));
  assert.match(text, /cortex-live\.jsonl/);
  const r = b.clearOldLogs();
  assert.strictEqual(r.removed, 1);
  assert.deepStrictEqual(fs.readdirSync(logs).sort(), ['cortex-live.jsonl']);
});
