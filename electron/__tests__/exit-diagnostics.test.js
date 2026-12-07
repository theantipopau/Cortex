'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createExitDiagnostics } = require('../exit-diagnostics');
const { findOrphans } = require('../orphan-processes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-exit-'));

test('a crash is written to exit.log and becomes the next-start notice; a clean quit clears it', () => {
  const dir = tmp();
  const app = new EventEmitter();
  const proc = new EventEmitter();
  proc.pid = 1234;
  const d = createExitDiagnostics({ dir, app, process: proc });
  d.install();
  app.emit('render-process-gone', {}, {}, { reason: 'crashed', exitCode: 133 });
  const notice = createExitDiagnostics({ dir, app: new EventEmitter(), process: Object.assign(new EventEmitter(), { pid: 1 }) }).previousExit();
  assert.strictEqual(notice.event, 'renderer-gone');
  assert.match(notice.reason, /crashed/);
  assert.match(fs.readFileSync(path.join(dir, 'exit.log'), 'utf8'), /renderer-gone/);
  const clean = createExitDiagnostics({ dir, app, process: proc });
  clean.markClean('test quit');
  assert.strictEqual(createExitDiagnostics({ dir, app: new EventEmitter(), process: Object.assign(new EventEmitter(), { pid: 2 }) }).previousExit(), null);
});

test('worker CLIs whose parent is gone are reported, not killed', () => {
  const rows = [
    { pid: 10, parentPid: 1, name: 'CortexOverlay.exe' },
    { pid: 11, parentPid: 10, name: 'claude.exe' },
    { pid: 12, parentPid: 99, name: 'agy.exe', command: 'agy -p=x' },
    { pid: 13, parentPid: 99, name: 'notepad.exe' },
  ];
  assert.deepStrictEqual(findOrphans(rows).map((p) => p.pid), [12]);
});
