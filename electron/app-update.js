'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn: nodeSpawn } = require('node:child_process');

const CHECK_MS = 24 * 3600000;
const WATCH_MS = 5000;
const START_MS = 5000;
const STATE_FILE = 'update-source.json';
const LOG_FILE = 'update.log';
const MAX_NOTES = 4000;

function compareVersions(a, b) {
  const split = (v) => {
    const [core, pre = ''] = String(v).trim().replace(/^v/i, '').split('-');
    return { nums: core.split('.').map((n) => Number(n) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** latest.json is untrusted input from a folder: validate every field. */
function parseLatest(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('latest.json is not an object');
  const version = String(raw.version || '').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('latest.json version is invalid');
  const file = String(raw.file || '').trim();
  if (!file || file !== path.basename(file) || /[\\/]/.test(file)) throw new Error('latest.json file must be a plain name');
  const sha256 = String(raw.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('latest.json sha256 is invalid');
  const notes = String(raw.notes == null ? '' : raw.notes).slice(0, MAX_NOTES);
  const date = String(raw.date == null ? '' : raw.date).slice(0, 40);
  return { version, file, sha256, notes, date };
}

const hashFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// A source is a folder or an https base URL whose files sit beside latest.json
// (for GitHub Releases: https://github.com/<owner>/<repo>/releases/latest/download).
const isWeb = (s) => /^https:\/\//i.test(s);
const webBase = (s) => s.replace(/\/+$/, '');
const MAX_INSTALLER = 512 * 1024 * 1024;
const readJson = (file, fsModule) => JSON.parse(fsModule.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

/**
 * Update source: a local folder or an https URL (GitHub Releases). Checks latest.json on start and every 24 h, never
 * installs on its own, verifies the installer hash, and refuses while any work
 * is active.
 */
function createAppUpdate({
  userData, getVersion, defaultSource = '', runner = null, ptyManager = null, runs = null, session = null,
  isAdvisorBusy = () => false, closeIdleSession = null,
  spawn = nodeSpawn, quit = () => {}, emit = () => {}, now = Date.now,
  setTimer = setTimeout, setEvery = setInterval, clearTimer = clearTimeout, clearEvery = clearInterval,
  fsModule = fs, logFile = null, fetch = globalThis.fetch,
} = {}) {
  const storeFile = path.join(userData, STATE_FILE);
  const logPath = logFile || path.join(userData, LOG_FILE);
  const load = () => {
    try { return readJson(storeFile, fsModule) || {}; } catch { return {}; }
  };
  const store = load();
  let source = typeof store.folder === 'string' ? store.folder.trim() : defaultSource; // a source saved as empty stays off
  let latest = null;
  let available = false;
  let error = null;
  let lastCheck = null;
  let checking = false;
  let timer = null;
  let every = null;
  let watch = null;
  let lastIdle = null;

  const log = (line) => {
    try {
      fsModule.mkdirSync(path.dirname(logPath), { recursive: true });
      fsModule.appendFileSync(logPath, `${new Date(now()).toISOString()} ${line}\n`);
    } catch { /* logging must never break an update */ }
  };

  // The loaded session knows which pane is the advisor; the PTY manager alone does not.
  const sessionPanes = () => {
    if (!session || typeof session.current !== 'function') return null;
    try {
      const cur = session.current();
      return cur && Array.isArray(cur.panes) ? cur.panes : [];
    } catch { return null; }
  };
  const paneRunning = (paneId) => {
    if (!ptyManager || typeof ptyManager.state !== 'function') return true;
    return ptyManager.state(paneId) === 'running';
  };
  const advisorBusy = () => {
    try { return isAdvisorBusy() === true; } catch { return true; }
  };
  // Only an idle advisor pane: no worker terminal, and Cortex is not working.
  const idleSession = () => {
    const panes = sessionPanes();
    if (!panes) return false;
    const advisor = panes.find((p) => p && p.kind === 'advisor');
    if (!advisor || panes.some((p) => p && p.kind !== 'advisor')) return false;
    return paneRunning(advisor.paneId) && !advisorBusy();
  };

  const busy = () => {
    if (runs && typeof runs.status === 'function' && runs.status()) return 'an Autopilot run is active';
    const jobs = runner && typeof runner.list === 'function' ? runner.list() : [];
    if (jobs.some((j) => j && (j.state === 'queued' || j.state === 'running'))) return 'a job is queued or running';
    const panes = sessionPanes();
    if (panes) {
      if (panes.some((p) => p && p.kind !== 'advisor')) return 'a terminal pane is open';
      const advisor = panes.find((p) => p && p.kind === 'advisor');
      if (advisor && paneRunning(advisor.paneId) && advisorBusy()) return 'Cortex is still working';
      if (!advisor) {
        const count = ptyManager && typeof ptyManager.count === 'function' ? ptyManager.count() : 0;
        if (count > 0) return 'a terminal pane is open';
      }
    } else {
      const count = ptyManager && typeof ptyManager.count === 'function' ? ptyManager.count() : 0;
      if (count > 0) return 'a terminal pane is open';
    }
    if (advisorBusy()) return 'Cortex is still working';
    return null;
  };

  const state = () => ({
    source,
    current: getVersion(),
    latest,
    available,
    error,
    lastCheck,
    busy: busy(),
    idleSession: idleSession(),
    disabled: !source,
  });

  async function check() {
    checking = true;
    lastCheck = now();
    if (!source) {
      latest = null; available = false; error = null; checking = false;
      log('check skipped: no update source');
      emit(state());
      return state();
    }
    try {
      let raw;
      if (isWeb(source)) {
        const r = await fetch(`${webBase(source)}/latest.json`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`latest.json: HTTP ${r.status}`);
        raw = JSON.parse(String(await r.text()).replace(/^﻿/, ''));
      } else raw = readJson(path.join(source, 'latest.json'), fsModule);
      latest = parseLatest(raw);
      available = compareVersions(latest.version, getVersion()) > 0;
      error = null;
      log(`check ${latest.version} (current ${getVersion()}): ${available ? 'update available' : 'up to date'}`);
    } catch (e) {
      latest = null; available = false;
      error = e && e.message ? e.message : String(e);
      log(`check failed: ${error}`);
    }
    checking = false;
    emit(state());
    return state();
  }

  async function install(options = {}) {
    const closeIdle = !!(options && options.closeIdle === true);
    if (!latest || !available) return { ok: false, error: 'no update available' };
    const reason = busy();
    if (reason) {
      log(`install refused: ${reason}`);
      return { ok: false, error: `Update refused: ${reason}.` };
    }
    let installer = path.join(source, latest.file);
    if (isWeb(source)) {
      // Download into the app data, then the same hash check as a folder source.
      installer = path.join(userData, 'updates', latest.file);
      try {
        const r = await fetch(`${webBase(source)}/${encodeURIComponent(latest.file)}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > MAX_INSTALLER) throw new Error('the installer is too large');
        fsModule.rmSync(path.dirname(installer), { recursive: true, force: true }); // only the newest installer is kept
        fsModule.mkdirSync(path.dirname(installer), { recursive: true });
        fsModule.writeFileSync(installer, buf);
      } catch (e) {
        log(`download failed: ${e && e.message ? e.message : e}`);
        return { ok: false, error: 'The update could not be downloaded; nothing was installed.' };
      }
    }
    let hash;
    try { hash = hashFile(installer); } catch { return { ok: false, error: 'The installer file is missing.' }; }
    if (hash.toLowerCase() !== latest.sha256) {
      log(`install rejected: sha256 mismatch for ${latest.file}`);
      return { ok: false, error: 'The download does not match its SHA-256; nothing was installed.' };
    }
    try {
      // The app quits right after this reply, while Inno has already unpacked
      // its files. NOCLOSEAPPLICATIONS stops Restart Manager from aborting
      // because the close button only hides the window to the tray.
      const installLog = path.join(userData, 'update-install.log');
      // Inno appends to its log: 5.7 MB by 13 Nov. Start fresh once it passes 1 MB.
      try { if (fsModule.statSync(installLog).size > 1024 * 1024) fsModule.rmSync(installLog, { force: true }); } catch { /* no log yet */ }
      const args = ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS', `/LOG=${installLog}`];
      const child = spawn(installer, args, { detached: true, stdio: 'ignore', windowsHide: true });
      if (child && typeof child.unref === 'function') child.unref();
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      log(`install failed: ${message}`);
      return { ok: false, error: message };
    }
    if (closeIdle && typeof closeIdleSession === 'function') {
      // The project is remembered by the workspace and restored on next start.
      try { closeIdleSession(); } catch { /* the app is quitting anyway */ }
      log('closed the idle Cortex session for the update');
    }
    log(`install started for ${latest.version} from ${installer}`);
    // Let the IPC reply and the log land before the window goes away.
    setTimer(() => quit(), 1200);
    return { ok: true, version: latest.version };
  }

  function setSource(next) {
    const value = typeof next === 'string' ? next.trim() : '';
    // A web source must be https: the installer it names runs with the user's rights.
    if (/^[a-z]+:\/\//i.test(value) && !isWeb(value)) return Promise.resolve({ ...state(), error: 'An update URL must start with https://' });
    source = value;
    try {
      fsModule.mkdirSync(userData, { recursive: true });
      fsModule.writeFileSync(storeFile, `${JSON.stringify({ folder: source }, null, 2)}\n`);
    } catch { /* the setting still applies for this run */ }
    latest = null; available = false; error = null;
    log(`source set to ${source || '(disabled)'}`);
    return check();
  }

  function start() {
    timer = setTimer(() => { void check(); }, START_MS);
    every = setEvery(() => { void check(); }, CHECK_MS);
    if (timer && timer.unref) timer.unref();
    if (every && every.unref) every.unref();
    // The banner offers "Close idle session" only from fresh state, so tell it when idle changes.
    watch = setEvery(() => { const s = state(); const key = `${s.idleSession}|${s.busy}`; if (key !== lastIdle) { lastIdle = key; emit(s); } }, WATCH_MS);
    if (watch && watch.unref) watch.unref();
  }
  function stop() { if (timer) clearTimer(timer); if (every) clearEvery(every); if (watch) clearEvery(watch); timer = null; every = null; watch = null; }

  return {
    state, check, install, setSource, start, stop,
    isChecking: () => checking,
    logPath,
    busyReason: busy,
  };
}

module.exports = { WATCH_MS, createAppUpdate, compareVersions, parseLatest, CHECK_MS, START_MS, STATE_FILE, LOG_FILE, MAX_NOTES };
