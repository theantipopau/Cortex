'use strict';
const fsDefault = require('node:fs');
const path = require('node:path');

// Write JSON through a temp file and a rename, so a crash never leaves half a file.
function writeJson(file, value, fs = fsDefault, space) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(value, null, space), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

const KEEP_CORRUPT = 3;

// Read a JSON store. Missing: undefined, no log. Unparseable: copy it to
// <file>.corrupt-<stamp> first, so the caller's next save cannot destroy it.
// Never logs the content.
function readJsonKeep(file, fs = fsDefault, log = console.warn) {
  const name = path.basename(file);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error && error.code !== 'ENOENT') log(`${name} could not be read: ${error.code || 'error'}`);
    return undefined;
  }
  try { return JSON.parse(text); } catch { /* kept aside below */ }
  try {
    const dir = path.dirname(file);
    const old = fs.readdirSync(dir).filter((n) => n.startsWith(`${name}.corrupt-`)).sort();
    // The same damage read twice (load runs often) needs no second copy.
    const newest = old[old.length - 1];
    if (newest && fs.readFileSync(path.join(dir, newest), 'utf8') === text) return undefined;
    const copy = `${name}.corrupt-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`;
    fs.copyFileSync(file, path.join(dir, copy));
    for (const n of [...old.filter((n) => n !== copy), copy].slice(0, -KEEP_CORRUPT)) fs.rmSync(path.join(dir, n), { force: true });
    log(`${name} could not be read; kept as ${copy}`);
  } catch (error) {
    log(`${name} could not be read and no copy was kept: ${(error && error.code) || 'error'}`);
  }
  return undefined;
}

module.exports = { writeJson, readJsonKeep };
