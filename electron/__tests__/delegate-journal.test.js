'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDelegateJournal } = require('../delegate-journal');

test('delegate journal persists rejected and accepted attempts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-delegates-'));
  const file = path.join(dir, 'delegates.json');
  const seen = [];
  try {
    const journal = createDelegateJournal({ file, now: () => 1000, onRecord: (a) => seen.push(a) });
    journal.record({
      worker: null, mode: 'edit', model: null, requestedPowers: [], files: [],
      reason: 'malformed call', accepted: false, rejectionReason: 'worker is required', jobId: null,
    });
    journal.record({
      worker: 'freebuff', mode: 'read', model: 'requested', chosenModel: 'chosen',
      requestedPowers: ['shell'], grantedPowers: ['shell'], files: ['Tools/'],
      reason: 'run validation', accepted: true, jobId: 'abc123', taskLength: 42,
    });
    const loaded = createDelegateJournal({ file }).list();
    assert.strictEqual(loaded.length, 2);
    assert.deepStrictEqual(loaded[0], {
      id: loaded[0].id, at: 1000, worker: null, mode: 'edit', model: null, chosenModel: null,
      requestedPowers: [], grantedPowers: [], files: [], reason: 'malformed call',
      accepted: false, rejectionReason: 'worker is required', jobId: null, taskLength: null,
    });
    assert.strictEqual(loaded[1].jobId, 'abc123');
    assert.deepStrictEqual(loaded[1].grantedPowers, ['shell']);
    assert.strictEqual(seen.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
