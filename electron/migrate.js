'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { API_WORKERS } = require('./api-workers');

const MARKER = 'migration.json';

// Cortex state lives in a handful of known files; Electron's caches do not.
// Only these are copied, so a dev profile's browser data never follows the app.
const FILES = [
  'profile.json', 'projects.json', 'cortex-engine.json', 'job-journal.json',
  'freebuff-last-usage.json', 'home-assistant.json', 'gemini.json', 'gemini-count.json',
  'local-llm.json', 'ha-remote.json', 'cortex-mcp.json', 'usage-snapshots.json',
  ...API_WORKERS.map((w) => w.keyFile), 'groq-summary.json', 'api-workers.json', 'cortex-debug.json', 'settings.json',
  'update-source.json', 'setup.json',
];
const DIRS = ['cortex-logs', 'job-mcp', 'snapshots'];

/**
 * The packaged app starts with a fresh `Local State`, so its safeStorage key
 * differs from the development profile's. Carry the DPAPI-wrapped key over
 * before Chromium reads it; copied tokens then decrypt instead of silently
 * disappearing.
 */
function adoptEncryptionKey({ source, userData, fsModule = fs } = {}) {
  try {
    const src = JSON.parse(fsModule.readFileSync(path.join(source, 'Local State'), 'utf8'));
    const key = src && src.os_crypt && src.os_crypt.encrypted_key;
    if (typeof key !== 'string' || !key) return false;
    const destFile = path.join(userData, 'Local State');
    let dest = {};
    try { dest = JSON.parse(fsModule.readFileSync(destFile, 'utf8')) || {}; } catch { /* fresh profile */ }
    dest.os_crypt = { ...(src.os_crypt || {}), ...(dest.os_crypt || {}), encrypted_key: key };
    fsModule.mkdirSync(userData, { recursive: true });
    fsModule.writeFileSync(destFile, JSON.stringify(dest));
    return true;
  } catch { return false; }
}

/**
 * Copy a development profile into the packaged app's userData once.
 * The source is only read, never moved or deleted, and an existing file in the
 * destination always wins, so a second run cannot overwrite live settings.
 */
function migrateProfile({
  userData, source, isPackaged = false, fsModule = fs, now = Date.now, verifySecrets = null,
} = {}) {
  if (!isPackaged) return { migrated: false, reason: 'not packaged' };
  if (!userData || !source) return { migrated: false, reason: 'no source' };
  const marker = path.join(userData, MARKER);
  if (fsModule.existsSync(marker)) return { migrated: false, reason: 'already migrated', marker: true };
  if (path.resolve(source) === path.resolve(userData)) return { migrated: false, reason: 'same profile' };
  try { fsModule.readdirSync(source); } catch { return { migrated: false, reason: 'no source' }; }

  const copied = [];
  const copyFile = (name) => {
    const from = path.join(source, name);
    const to = path.join(userData, name);
    try {
      if (!fsModule.existsSync(from) || fsModule.existsSync(to)) return;
      fsModule.mkdirSync(path.dirname(to), { recursive: true });
      fsModule.copyFileSync(from, to);
      copied.push(name);
    } catch { /* one unreadable file must not stop the rest */ }
  };
  for (const name of FILES) copyFile(name);
  for (const name of DIRS) {
    const from = path.join(source, name);
    const to = path.join(userData, name);
    try {
      if (!fsModule.existsSync(from) || fsModule.existsSync(to)) continue;
      fsModule.cpSync(from, to, { recursive: true, force: false, errorOnExist: false });
      copied.push(`${name}/`);
    } catch { /* keep going */ }
  }
  if (!copied.length) return { migrated: false, reason: 'no data' };

  // Adopt the source key before the caller proves the copied tokens decrypt.
  const keyAdopted = adoptEncryptionKey({ source, userData, fsModule });
  let secrets = null;
  try { if (typeof verifySecrets === 'function') secrets = verifySecrets(userData); } catch { secrets = null; }
  const record = { at: new Date(now()).toISOString(), from: source, files: copied, keyAdopted, secrets };
  fsModule.mkdirSync(userData, { recursive: true });
  fsModule.writeFileSync(marker, `${JSON.stringify(record, null, 2)}\n`);
  return { migrated: true, files: copied, secrets, record };
}

/**
 * Verification needs safeStorage, which is only ready after app startup, while
 * the copy must happen before Chromium opens `Local State`. Fill the marker in
 * on the first start after the copy; later starts leave it alone.
 */
function verifyMigratedSecrets({ userData, verifySecrets, fsModule = fs } = {}) {
  if (typeof verifySecrets !== 'function') return null;
  const marker = path.join(userData, MARKER);
  let record = null;
  try { record = JSON.parse(fsModule.readFileSync(marker, 'utf8')); } catch { return null; }
  if (!record || Array.isArray(record.secrets)) return record;
  record.secrets = verifySecrets(userData);
  try { fsModule.writeFileSync(marker, `${JSON.stringify(record, null, 2)}\n`); } catch { /* keep the marker readable */ }
  return record;
}

/** True when any encrypted store could not be decrypted after migration. */
function needsSecretReentry(record) {
  return !!(record && Array.isArray(record.secrets) && record.secrets.some((s) => s && s.ok === false));
}

module.exports = { migrateProfile, verifyMigratedSecrets, adoptEncryptionKey, needsSecretReentry, MARKER, FILES, DIRS };
