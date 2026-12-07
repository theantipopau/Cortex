'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createJobRunner } = require('../jobs');
const { startCortexMcp } = require('../cortex-mcp');

let gitOk = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { gitOk = false; }
const skip = gitOk ? false : 'git is not available';

const WORKERS = [
  { id: 'claude-sonnet', label: 'Claude Sonnet', strengths: ['Solid'], enabled: true },
  { id: 'claude-haiku', label: 'Claude Haiku', strengths: ['Mechanical'], enabled: true },
];

test('autopilot run: parallel read jobs + shell edit job, notify done, end_run', { skip }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-ap-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });

  const seenPowers = [];
  const read = { async run({ onLine }) { onLine('reading'); return { result: 'read ok' }; } };
  const edit = { async run({ cwd, powers }) { seenPowers.push(powers); fs.writeFileSync(path.join(cwd, 'out.txt'), 'x'); return { result: 'edited' }; } };
  const runner = createJobRunner({ adapters: { 'claude-haiku': read, 'claude-sonnet': edit }, getProjectPath: () => repo });
  const notes = [];
  const configPath = path.join(dir, 'cortex-mcp.json');
  const srv = await startCortexMcp({ runner, workers: WORKERS, configPath, getProjectPath: () => repo, notify: async (n) => { notes.push(n); } });
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.cortex;
  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  t.after(async () => { await client.close(); await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    let data = null;
    try { data = JSON.parse(r.content[0].text); } catch { /* error text */ }
    return { ...r, data, text: r.content[0].text };
  };

  assert.ok((await call('start_run', { goal: 'ship the thing' })).data.runId);
  // Cortex writes its own checklist, then reads it back
  fs.mkdirSync(path.join(repo, '.cortex'));
  fs.writeFileSync(path.join(repo, '.cortex', 'plan.md'), '- [ ] a\n- [ ] b\n');
  assert.match(fs.readFileSync(path.join(repo, '.cortex', 'plan.md'), 'utf8'), /\[ \] a/);

  const ids = [];
  for (const task of ['r1', 'r2']) ids.push((await call('delegate', { worker: 'claude-haiku', task, mode: 'read' })).data.jobId);
  const ed = await call('delegate', { worker: 'claude-sonnet', task: 'build', mode: 'edit', powers: ['shell'] });
  assert.ok(ed.data.jobId, ed.text);
  ids.push(ed.data.jobId);

  let states = [];
  for (let i = 0; i < 20; i++) {
    states = (await call('wait_jobs', { jobIds: ids, waitMs: 5000 })).data.jobs;
    if (states.every((s) => s.state === 'done')) break;
  }
  assert.ok(states.every((s) => s.state === 'done'), JSON.stringify(states));
  assert.deepStrictEqual(seenPowers[0], ['shell']);
  assert.deepStrictEqual((await call('job_result', { jobId: ed.data.jobId })).data.changedFiles, ['out.txt']);

  assert.strictEqual((await call('notify', { kind: 'done', message: 'all done' })).data.notified, true);
  assert.deepStrictEqual(notes, [{ kind: 'done', message: 'all done' }]);
  assert.strictEqual((await call('end_run', { summary: 'finished' })).data.ended, true);
});
