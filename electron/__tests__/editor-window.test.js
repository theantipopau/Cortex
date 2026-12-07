'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { restoreEditorWindow, SCRIPT } = require('../editor-window');

test('restores only a minimized UnrealEditor, without taking focus, and only on Windows', async () => {
  assert.match(SCRIPT, /Get-Process UnrealEditor/);
  assert.match(SCRIPT, /IsIconic/);
  assert.match(SCRIPT, /ShowWindowAsync\(\$_\.MainWindowHandle, 4\)/);
  assert.strictEqual(await restoreEditorWindow({ platform: 'linux', run: () => assert.fail('must not run') }), false);
  const calls = [];
  const run = (cmd, args, opts, cb) => { calls.push([cmd, opts.windowsHide]); cb(null, 'restored\r\n'); };
  assert.strictEqual(await restoreEditorWindow({ platform: 'win32', run }), true);
  assert.deepStrictEqual(calls, [['powershell.exe', true]]);
  assert.strictEqual(await restoreEditorWindow({ platform: 'win32', run: (c, a, o, cb) => cb(new Error('x')) }), false);
});

test('an unreal job waits for the restore; other jobs do not call it', async () => {
  const { createJobRunner } = require('../jobs');
  const seen = [];
  const runner = createJobRunner({
    adapters: { 'claude-sonnet': { run: async () => ({ result: 'ok' }) } },
    getProjectPath: () => require('node:os').tmpdir(), gitBaseline: async () => ({ failed: true }),
    beforeEditorJob: async (job) => { seen.push(job.powers.join()); },
  });
  runner.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: ['unreal'] });
  runner.start({ worker: 'claude-sonnet', task: 't', mode: 'read' });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(seen, ['unreal']);
});
