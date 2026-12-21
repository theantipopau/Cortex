'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCliUpdates, compareVersions } = require('../cli-updates');
const { registerIpc } = require('../ipc');

const CLAUDE_WINGET = 'C:\\Users\\m\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_x\\claude.exe';
const CLAUDE_NATIVE = 'C:\\Users\\m\\.local\\bin\\claude.exe';
const CODEX_EXE = 'C:\\Users\\m\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
const COPILOT_SHIM = 'E:\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe';
const COPILOT_APP = 'C:\\Users\\m\\AppData\\Local\\GitHubCopilotCLI\\copilot.exe';
const FREEBUFF_CMD = 'C:\\Users\\m\\AppData\\Roaming\\npm\\freebuff.cmd';
const GEMINI_CMD = 'C:\\Users\\m\\AppData\\Roaming\\npm\\gemini.cmd';
const AGY_EXE = 'C:\\Users\\m\\AppData\\Local\\agy\\bin\\agy.exe';

// fake execFile: answers by command line, records every call
function fake(over = {}) {
  const calls = [];
  const base = {
    [`where.exe claude`]: `${CLAUDE_WINGET}\n`,
    [`where.exe codex`]: `${CODEX_EXE}\n`,
    [`where.exe copilot`]: `${COPILOT_SHIM}\n${COPILOT_APP}\n`,
    [`where.exe freebuff`]: `${FREEBUFF_CMD}\n`,
    [`where.exe gemini`]: `${GEMINI_CMD}\n`,
    [`where.exe agy`]: `${AGY_EXE}\n`,
    'npm ls -g': JSON.stringify({ dependencies: { freebuff: { version: '0.2.35' }, 'freebuff-mcp': { version: '0.2.6' }, '@google/gemini-cli': { version: '0.66.0' } } }),
    'npm view freebuff version': '0.2.36\n',
    'npm view freebuff-mcp version': '0.2.6\n',
    'npm view @anthropic-ai/claude-code version': '2.1.318\n',
    'npm view @openai/codex version': '0.166.0\n',
    'npm view @github/copilot version': '1.0.105\n',
    'npm view @google/gemini-cli version': '0.66.0\n',
    'claude.exe --version': '2.1.302 (Claude Code)\n',
    'claude.exe --help': 'Commands:\n  update|upgrade  Check for updates and install if available\n',
    'codex.exe --version': 'codex-cli 0.166.0\n',
    'codex.exe --help': 'Commands:\n  update            Update Codex to the latest version\n',
    'copilot.exe --version': 'GitHub Copilot CLI 1.0.105.\n',
    'copilot.exe --help': 'Commands:\n  update       Download the latest version\n',
    'freebuff.cmd --version': '0.2.36\n',
    'gemini.cmd --version': '0.66.0\n',
    'agy.exe --version': '1.4.12\n',
    'agy.exe --help': 'Available subcommands:\n  update          Update CLI\n',
    'agy.exe changelog': '1.4.12:\n· Fixed a thing\n\n1.4.11:\n· Older\n',
    'agy.exe models': 'Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-sonnet-4-6\tClaude Sonnet 4.6\nclaude-opus-4-6-thinking\tClaude Opus 4.6\n',
    'npm i -g': 'added 1 package\n',
    'claude.exe update': 'Successfully updated\n',
    'codex.exe update': 'Updated Codex\n',
    'copilot.exe update': 'Downloaded latest\n',
    'agy.exe update': 'Updated CLI\n',
    'winget upgrade': 'Successfully installed\n',
  };
  const execFile = (cmd, args, opts, cb) => {
    calls.push([cmd, ...args]);
    const line = [cmd, ...args].join(' ');
    const table = { ...base, ...over };
    const hit = Object.entries(table).find(([k]) => line.includes(k));
    if (!hit || hit[1] === null) cb(new Error('boom'), 'bad', ''); else cb(null, hit[1], '');
  };
  return { execFile, calls };
}
const mk = (over = {}, jobs = []) => {
  const f = fake(over);
  // These tests exercise updater discovery, not Windows process creation; keep
  // their command lines stable while launch.test.js covers the real launcher.
  const launch = (cmd, args, { platform }) => (platform === 'win32' && (/\.(cmd|bat)$/i.test(cmd) || cmd === 'npm')
    ? { command: 'cmd.exe', args: ['/d', '/s', '/c', cmd, ...args] }
    : { command: cmd, args });
  return { ...f, cli: createCliUpdates({ execFile: f.execFile, launch, runner: { list: () => jobs }, platform: 'win32' }) };
};

test('compareVersions is numeric, not lexical', () => {
  assert.strictEqual(compareVersions('1.2.0', '1.10.0'), -1);
  assert.strictEqual(compareVersions('2.0.0', '1.99.99'), 1);
  assert.strictEqual(compareVersions('1.2.3', '1.2.3'), 0);
});

test('detection uses where.exe, npm ls and --help, never a hardcoded path', async () => {
  const { cli, calls } = mk();
  await cli.refresh();
  const by = Object.fromEntries(cli.status().map((s) => [s.id, s]));
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'where.exe').map((c) => c[1]).sort(), ['agy', 'claude', 'codex', 'copilot', 'freebuff', 'gemini']);
  assert.ok(!calls.some((c) => c.some((a) => /alice/i.test(a))), 'no user path is built in');
  assert.strictEqual(by.claude.installed, '2.1.302');
  assert.strictEqual(by.claude.latest, '2.1.318');
  assert.strictEqual(by.claude.source, 'winget');
  assert.strictEqual(by.claude.updatable, true);
  assert.strictEqual(by.claude.updateAvailable, true);
});

test('copilot skips the VS Code shim and uses the standalone CLI', async () => {
  const { cli, calls } = mk();
  await cli.refresh();
  const by = Object.fromEntries(cli.status().map((s) => [s.id, s]));
  assert.strictEqual(by.copilot.path, COPILOT_APP);
  assert.strictEqual(by.copilot.installed, '1.0.105');
  assert.strictEqual(by.copilot.updateAvailable, false);
  assert.ok(calls.some((c) => c.join(' ').includes('copilot.exe --help')));
});

test('freebuff reports the program version, not the npm launcher', async () => {
  const { cli } = mk();
  await cli.refresh();
  const fb = cli.status().find((s) => s.id === 'freebuff');
  assert.strictEqual(fb.installed, '0.2.36', 'freebuff --version is the real program');
  assert.strictEqual(fb.launcher, '0.2.35', 'npm ls is the launcher');
  assert.strictEqual(fb.latest, '0.2.36');
  assert.strictEqual(fb.updateAvailable, false, 'the program is already current');
  assert.strictEqual(fb.note, 'launcher 0.2.35');
});

test('agy reads its latest version from changelog and its Claude models', async () => {
  const { cli } = mk();
  await cli.refresh();
  const agy = cli.status().find((s) => s.id === 'agy');
  assert.deepStrictEqual([agy.installed, agy.latest, agy.updateAvailable], ['1.4.12', '1.4.12', false]);
  assert.strictEqual(agy.updatable, true);
  assert.strictEqual(agy.antigravityClaude, true);
});

test('agy without Claude models marks antigravity-claude unavailable', async () => {
  const { cli } = mk({ 'agy.exe models': 'gemini-3.8-flash-high\tGemini\n' });
  await cli.refresh();
  const agy = cli.status().find((s) => s.id === 'agy');
  assert.strictEqual(agy.antigravityClaude, false);
  assert.match(agy.note, /antigravity-claude unavailable/);
});

test('gemini is shown but never updated', async () => {
  const { cli, calls } = mk();
  await cli.refresh();
  const gem = cli.status().find((s) => s.id === 'gemini');
  assert.strictEqual(gem.installed, '0.66.0');
  assert.strictEqual(gem.updatable, false);
  assert.strictEqual(gem.updateAvailable, false);
  assert.match(gem.note, /shown only/);
  const before = calls.length;
  assert.deepStrictEqual(await cli.update('gemini'), { ok: false, output: 'not updatable' });
  assert.strictEqual(calls.length, before);
});

test('missing CLIs become unknown entries, never throw', async () => {
  const { cli } = mk({ 'where.exe agy': null, 'where.exe codex': null });
  await cli.refresh();
  const by = Object.fromEntries(cli.status().map((s) => [s.id, s]));
  assert.deepStrictEqual([by.agy.installed, by.agy.updatable, by.agy.updateAvailable], [null, false, false]);
  assert.strictEqual(by.codex.installed, null);
});

test('update refuses unknown ids and CLIs with no verified updater', async () => {
  const { cli, calls } = mk({ 'where.exe freebuff': null });
  await cli.refresh();
  for (const id of ['rm -rf', '', 5, undefined, '__proto__', 'constructor']) {
    assert.strictEqual((await cli.update(id)).ok, false);
  }
  const before = calls.length;
  assert.strictEqual((await cli.update('freebuff')).ok, false);
  assert.strictEqual(calls.length, before);
});

test('update refused while a job is queued or running', async () => {
  for (const state of ['queued', 'running']) {
    const { cli, calls } = mk({}, [{ id: 'a', state }]);
    await cli.refresh();
    const before = calls.length;
    const r = await cli.update('freebuff');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(calls.length, before);
  }
});

test('each CLI runs its own verified updater, then re-checks', async () => {
  const { cli, calls } = mk();
  await cli.refresh();
  assert.strictEqual((await cli.update('claude')).ok, true);
  assert.ok(calls.some((c) => c.join(' ') === `${CLAUDE_WINGET} update`));
  assert.strictEqual((await cli.update('codex')).ok, true);
  assert.ok(calls.some((c) => c.join(' ') === `${CODEX_EXE} update`));
  assert.strictEqual((await cli.update('copilot')).ok, true);
  assert.ok(calls.some((c) => c.join(' ') === `${COPILOT_APP} update`));
  assert.strictEqual((await cli.update('agy')).ok, true);
  assert.ok(calls.some((c) => c.join(' ') === `${AGY_EXE} update`));
});

test('a failing vendor updater on a WinGet install falls back to winget', async () => {
  const { cli, calls } = mk({ 'claude.exe update': null });
  await cli.refresh();
  const r = await cli.update('claude');
  assert.strictEqual(r.ok, true);
  assert.ok(calls.some((c) => c[0] === 'winget' && c[1] === 'upgrade' && c.includes('Anthropic.ClaudeCode')));
});

test('npm update uses fixed cmd.exe args', async () => {
  const { cli, calls } = mk();
  await cli.refresh();
  await cli.update('freebuff');
  assert.deepStrictEqual(calls.find((c) => c.includes('i') && c.includes('freebuff@latest')), ['cmd.exe', '/d', '/s', '/c', 'npm', 'i', '-g', 'freebuff@latest']);
});

test('second update refused while one runs', async () => {
  let release;
  const f = fake();
  const execFile = (cmd, args, o, cb) => {
    if (args[0] === 'update') { release = () => cb(null, 'ok', ''); return; }
    f.execFile(cmd, args, o, cb);
  };
  const cli = createCliUpdates({ execFile, runner: { list: () => [] }, platform: 'win32' });
  await cli.refresh();
  const first = cli.update('codex');
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual((await cli.update('agy')).ok, false);
  release(); await first;
});

test('failed update returns ok:false with the output tail', async () => {
  const { cli } = mk({ 'codex.exe update': null });
  await cli.refresh();
  assert.deepStrictEqual(await cli.update('codex'), { ok: false, output: 'bad' });
});

test('cli:status and cli:update ipc delegate; absent without cli', async () => {
  const handlers = {};
  const base = { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, session: {}, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, isTrustedSender: () => true };
  registerIpc({ ...base, cli: { status: () => [{ id: 'x' }], update: async (id) => ({ ok: true, output: id }) } });
  assert.deepStrictEqual(await handlers['cli:status']({}), [{ id: 'x' }]);
  assert.deepStrictEqual(await handlers['cli:update']({}, 'claude'), { ok: true, output: 'claude' });
  const h2 = {};
  registerIpc({ ...base, ipcMain: { handle: (ch, fn) => { h2[ch] = fn; } } });
  assert.strictEqual(h2['cli:status'], undefined);
});

// 3.2.2: `claude --model opus` on an older CLI quietly runs Opus 5.5.
test('a Claude CLI older than 2.1.354 says which models it cannot run', async () => {
  const claudeAt = async (v) => (await createCliUpdates({ execFile: fake({ 'claude.exe --version': `${v} (Claude Code)\n` }).execFile, platform: 'win32' }).refresh(['claude'])).find((s) => s.id === 'claude');
  assert.match((await claudeAt('2.1.341')).modelNote, /2\.1\.354.*Opus 5\.6 and Sonnet 5\.6/);
  assert.strictEqual((await claudeAt('2.1.354')).modelNote, undefined);
});
