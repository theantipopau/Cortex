'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { isAssetLoadFailure } = require('../load-guard');

test('detects a relative asset console failure and ignores unrelated errors', () => {
  assert.strictEqual(isAssetLoadFailure('Failed to load resource: net::ERR_FILE_NOT_FOUND', 'file:///C:/app/client/dist/assets/index.js'), true);
  assert.strictEqual(isAssetLoadFailure('net::ERR_FILE_NOT_FOUND', 'file:///C:/app/client/dist/assets/index.css'), true);
  assert.strictEqual(isAssetLoadFailure('Failed to load resource: net::ERR_CONNECTION_REFUSED', 'http://127.0.0.1/workspace.html'), false);
  assert.strictEqual(isAssetLoadFailure('something else', 'file:///C:/app/client/dist/assets/index.js'), false);
});

test('the local error page carries the exact launch instruction', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'load-error.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/\s+\./g, '.').trim();
  assert.match(text, /Build is not Electron-ready\. Run npm run electron\./);
});
