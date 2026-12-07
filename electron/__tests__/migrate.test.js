'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { migrateProfile, verifyMigratedSecrets, needsSecretReentry, MARKER } = require('../migrate');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-migrate-'));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('copies Cortex data once and leaves the source untouched', () => {
  const root = tmp();
  const source = path.join(root, 'Electron');
  const userData = path.join(root, 'Cortex Overlay');
  write(path.join(source, 'profile.json'), '{"userName":"Alex"}');
  write(path.join(source, 'home-assistant.json'), '{"url":"http://ha","enc":"abc"}');
  write(path.join(source, 'cortex-logs', 'session.jsonl'), '{"event":"x"}\n');
  write(path.join(source, 'Cache', 'junk.bin'), 'no');

  const result = migrateProfile({
    userData, source, isPackaged: true, now: () => Date.UTC(2026, 10, 4, 12),
    verifySecrets: (dir) => [{ file: 'home-assistant.json', ok: fs.existsSync(path.join(dir, 'home-assistant.json')) }],
  });
  assert.strictEqual(result.migrated, true);
  assert.deepStrictEqual(result.files.sort(), ['cortex-logs/', 'home-assistant.json', 'profile.json']);
  assert.strictEqual(fs.readFileSync(path.join(userData, 'profile.json'), 'utf8'), '{"userName":"Alex"}');
  assert.strictEqual(fs.readFileSync(path.join(userData, 'cortex-logs', 'session.jsonl'), 'utf8'), '{"event":"x"}\n');
  assert.ok(!fs.existsSync(path.join(userData, 'Cache')), 'Electron caches are not part of the profile');
  assert.ok(fs.existsSync(path.join(source, 'profile.json')), 'the source is copied, never moved');

  const marker = JSON.parse(fs.readFileSync(path.join(userData, MARKER), 'utf8'));
  assert.strictEqual(marker.from, source);
  assert.strictEqual(marker.at, '2026-11-04T12:00:00.000Z');
  assert.strictEqual(needsSecretReentry(marker), false);
});

test('a second start is skipped and never overwrites live settings', () => {
  const root = tmp();
  const source = path.join(root, 'Electron');
  const userData = path.join(root, 'Cortex Overlay');
  write(path.join(source, 'profile.json'), '{"userName":"Alex"}');
  assert.strictEqual(migrateProfile({ userData, source, isPackaged: true }).migrated, true);
  fs.writeFileSync(path.join(userData, 'profile.json'), '{"userName":"Alex updated"}');
  const again = migrateProfile({ userData, source, isPackaged: true });
  assert.strictEqual(again.migrated, false);
  assert.strictEqual(again.reason, 'already migrated');
  assert.strictEqual(fs.readFileSync(path.join(userData, 'profile.json'), 'utf8'), '{"userName":"Alex updated"}');
});

test('nothing is written when the source has no Cortex data or the app is not packaged', () => {
  const root = tmp();
  const empty = path.join(root, 'Electron');
  fs.mkdirSync(empty, { recursive: true });
  const userData = path.join(root, 'Cortex Overlay');
  const none = migrateProfile({ userData, source: empty, isPackaged: true });
  assert.strictEqual(none.migrated, false);
  assert.strictEqual(fs.existsSync(path.join(userData, MARKER)), false);
  const dev = migrateProfile({ userData, source: empty, isPackaged: false });
  assert.strictEqual(dev.reason, 'not packaged');
});

test('adopts the source safeStorage key so copied secrets decrypt', () => {
  const root = tmp();
  const source = path.join(root, 'Electron');
  const userData = path.join(root, 'Cortex Overlay');
  write(path.join(source, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'source-key', audit_enabled: true }, other: 1 }));
  write(path.join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'stale-key' }, other: 2 }));
  write(path.join(source, 'home-assistant.json'), '{"enc":"abc"}');
  const result = migrateProfile({ userData, source, isPackaged: true });
  const local = JSON.parse(fs.readFileSync(path.join(userData, 'Local State'), 'utf8'));
  assert.strictEqual(local.os_crypt.encrypted_key, 'source-key');
  assert.strictEqual(local.os_crypt.audit_enabled, true);
  assert.strictEqual(local.other, 2, 'unrelated Local State keys survive');
  assert.strictEqual(result.record.keyAdopted, true);
});

test('secret verification can be filled in after app startup', () => {
  const root = tmp();
  const source = path.join(root, 'Electron');
  const userData = path.join(root, 'Cortex Overlay');
  write(path.join(source, 'gemini.json'), '{"enc":"abc"}');
  migrateProfile({ userData, source, isPackaged: true });
  const marker = path.join(userData, MARKER);
  assert.strictEqual(JSON.parse(fs.readFileSync(marker, 'utf8')).secrets, null);
  verifyMigratedSecrets({ userData, verifySecrets: () => [{ file: 'gemini.json', ok: true }] });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(marker, 'utf8')).secrets, [{ file: 'gemini.json', ok: true }]);
  verifyMigratedSecrets({ userData, verifySecrets: () => { throw new Error('must not re-run'); } });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(marker, 'utf8')).secrets, [{ file: 'gemini.json', ok: true }]);
});

test('an undecryptable secret is recorded so setup can ask for the key again', () => {
  const root = tmp();
  const source = path.join(root, 'Electron');
  const userData = path.join(root, 'Cortex Overlay');
  write(path.join(source, 'gemini.json'), '{"enc":"broken"}');
  const result = migrateProfile({
    userData, source, isPackaged: true,
    verifySecrets: () => [{ file: 'gemini.json', ok: false }],
  });
  assert.strictEqual(result.migrated, true);
  assert.strictEqual(needsSecretReentry(result.record), true);
});
