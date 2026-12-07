'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCortexTrace } = require('../cortex-trace');
const { registerIpc } = require('../ipc');

test('debug trace IPC gets, toggles, rejects bad values, and opens the trace', async () => {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const trace = createCortexTrace({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'trace-ipc-')), now: () => Date.UTC(2026, 10, 2, 19, 42) });
  const calls = { saved: null, open: 0, file: 0 };
  const ptyManager = {
    onData: () => () => {}, onState: () => () => {}, write: () => {}, state: () => 'running', read: () => ({ text: '', cursor: 0, truncated: false }),
  };
  registerIpc({
    ipcMain, session: { current: () => null }, projects: { list: () => [] }, workers: [], ptyManager, send: () => {},
    showOpenDialog: async () => ({ canceled: true }), isTrustedSender: () => true,
    debugTrace: trace,
    saveDebug: (on) => { calls.saved = on; return trace.setEnabled(on); },
    openDebugLogs: () => { calls.open += 1; return 'folder'; },
    openDebugFile: () => { calls.file += 1; return 'file'; },
  });

  const got = await handlers['debug:get']({});
  assert.strictEqual(got.enabled, true);
  assert.ok(got.file);

  const off = await handlers['debug:set']({}, false);
  assert.strictEqual(off.enabled, false);
  assert.strictEqual(calls.saved, false);
  assert.deepStrictEqual(await handlers['debug:set']({}, 'yes'), { error: 'invalid value' });
  assert.strictEqual(calls.saved, false);

  const on = await handlers['debug:set']({}, true);
  assert.strictEqual(on.enabled, true);
  assert.strictEqual(await handlers['debug:open']({}), 'folder');
  assert.strictEqual(await handlers['debug:openFile']({}), 'file');
  assert.strictEqual(calls.open, 1);
  assert.strictEqual(calls.file, 1);
});
