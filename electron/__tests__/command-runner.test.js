'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createCommandAdapter, matchAllowed, windowsLine } = require('../command-runner');

const ALLOWED = ['Tools/Validation/package_client.cmd', 'UnrealEditor-Cmd.exe E:\\Game\\Game.uproject -run=pythonscript -script=Tools/Unreal/check.py'];

function fake({ code = 0, out = '', hang = false } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 77;
    calls.push({ cmd, args, opts, child });
    if (!hang) setImmediate(() => { child.stdout.end(out); child.stderr.end(''); setTimeout(() => child.emit('close', code), 5); });
    return child;
  };
  return { spawn, calls };
}
const sig = () => new AbortController().signal;

test('only an exact allow-list entry matches, however the caller wrote slashes, case or spaces', () => {
  assert.strictEqual(matchAllowed('tools\\validation\\Package_Client.cmd', ALLOWED), ALLOWED[0]);
  assert.strictEqual(matchAllowed('  Tools/Validation/package_client.cmd  ', ALLOWED), ALLOWED[0]);
  assert.strictEqual(matchAllowed('Tools/Validation/package_client.cmd -extra', ALLOWED), null);
  assert.strictEqual(matchAllowed('Tools/Validation/package_client.cmd & del x', ALLOWED), null);
  assert.strictEqual(matchAllowed('', ALLOWED), null);
});

test('the program path gets backslashes for cmd.exe; arguments stay as written', () => {
  assert.strictEqual(windowsLine('Tools/Validation/build.cmd'), 'Tools\\Validation\\build.cmd');
  assert.strictEqual(windowsLine('UnrealEditor-Cmd.exe -script=Tools/Unreal/x.py'), 'UnrealEditor-Cmd.exe -script=Tools/Unreal/x.py');
});

test('runs the entry as listed (never the text the caller typed), keeps the log tail and reports exit 0', async () => {
  const f = fake({ out: 'cooking\nBUILD SUCCESSFUL\n' });
  const ad = createCommandAdapter({ spawn: f.spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  const lines = [];
  const r = await ad.run({ task: 'tools\\validation\\package_client.cmd', cwd: 'E:/Game', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(f.calls[0].cmd, 'cmd.exe');
  assert.deepStrictEqual(f.calls[0].args, ['/d', '/s', '/c', '"Tools\\Validation\\package_client.cmd"']);
  assert.strictEqual(f.calls[0].opts.cwd, 'E:/Game');
  assert.deepStrictEqual(lines, ['cooking', 'BUILD SUCCESSFUL']);
  assert.match(r.result, /Exit code: 0\nLast lines:\ncooking\nBUILD SUCCESSFUL/);
  assert.strictEqual(ad.timeoutMs, 3 * 60 * 60 * 1000);
});

test('a non-zero exit is an error with the last line; a command off the list never starts', async () => {
  const f = fake({ code: 6, out: 'ERROR: cook failed\n' });
  const ad = createCommandAdapter({ spawn: f.spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  await assert.rejects(ad.run({ task: ALLOWED[0], cwd: '/p', signal: sig(), onLine() {} }), /exit code 6: ERROR: cook failed/);
  await assert.rejects(async () => ad.run({ task: 'format c:', cwd: '/p', signal: sig(), onLine() {} }), /not on the allow-list/);
  assert.strictEqual(f.calls.length, 1);
});

test('cancel kills the process tree', async () => {
  const f = fake({ hang: true });
  const killed = [];
  const ad = createCommandAdapter({ spawn: f.spawn, loadAllowed: () => ALLOWED, platform: 'win32', execFile: (c, a, cb) => { killed.push([c, a.join(' ')]); cb(); } });
  const ctl = new AbortController();
  const p = ad.run({ task: ALLOWED[0], cwd: '/p', signal: ctl.signal, onLine() {} });
  ctl.abort();
  await assert.rejects(p, /aborted/);
  assert.deepStrictEqual(killed, [['taskkill', '/T /F /PID 77']]);
});

// 30 Nov: a bare .ps1 entry opened in Notepad and counted as done; it now runs through PowerShell.
test('windowsLine runs a bare .ps1 with PowerShell and leaves explicit powershell lines alone', () => {
  assert.strictEqual(windowsLine('scripts/play-test.ps1'), 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\play-test.ps1');
  assert.strictEqual(windowsLine('scripts/play.ps1 -Build release'), 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\play.ps1 -Build release');
  assert.strictEqual(windowsLine('"my scripts/run it.ps1" -x'), 'powershell -NoProfile -ExecutionPolicy Bypass -File "my scripts\\run it.ps1" -x');
  assert.strictEqual(windowsLine('powershell -NoProfile -ExecutionPolicy Bypass -File scripts/play.ps1'), 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/play.ps1');
  assert.strictEqual(windowsLine('scripts/play-test.cmd'), 'scripts\\play-test.cmd');
});

// 3.1.6 token trim: run_command takes per-run env, so Cortex need not edit playtest.env for one run.
test('validateRunEnv refuses PATH, GROQ_API_KEY, lower-case names and newlines', () => {
  const { validateRunEnv } = require('../command-runner');
  assert.deepStrictEqual(validateRunEnv({ PLAYTEST_SECONDS: '120', MAP_NAME: 'L_Arena' }), { PLAYTEST_SECONDS: '120', MAP_NAME: 'L_Arena' });
  assert.deepStrictEqual(validateRunEnv(undefined), {});
  assert.throws(() => validateRunEnv({ PATH: 'C:/x' }), /^Error: run_command env: /);
  assert.throws(() => validateRunEnv({ Path: 'C:/x' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ GROQ_API_KEY: 'x' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ MY_TOKEN_X: 'x' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ SECRETS: 'x' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ NODE_OPTIONS: '--x' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ playtest: '1' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ A: 'one\ntwo' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ A: 'one\rtwo' }), /run_command env: /);
  assert.throws(() => validateRunEnv({ A: 'x'.repeat(401) }), /run_command env: /);
  assert.throws(() => validateRunEnv({ A: 5 }), /run_command env: /);
  assert.throws(() => validateRunEnv(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`K${i}`, '1']))), /run_command env: /);
});

test('the command gets its env on top of the app env, and the log names it without values', async () => {
  const f = fake({ out: 'ok\n' });
  const ad = createCommandAdapter({ spawn: f.spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  const lines = [];
  await ad.run({ task: ALLOWED[0], cwd: '/p', signal: sig(), onLine: (l) => lines.push(l), env: { PLAYTEST_SECONDS: '120', MAP_NAME: 'L_Arena' } });
  assert.strictEqual(f.calls[0].opts.env.PLAYTEST_SECONDS, '120');
  assert.strictEqual(f.calls[0].opts.env.PATH, process.env.PATH);
  assert.strictEqual(lines[0], '[env] PLAYTEST_SECONDS, MAP_NAME');
  assert.ok(!lines.join('\n').includes('120'));
  const g = fake();
  const h = createCommandAdapter({ spawn: g.spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  await assert.rejects(async () => h.run({ task: ALLOWED[0], cwd: '/p', signal: sig(), onLine() {}, env: { PATH: 'C:/evil' } }), /run_command env: /);
  assert.strictEqual(g.calls.length, 0);
});

// 3.1.7 (R8): cargo test exit 101 was reported by its last line, a warning, hiding the failure.
test('a failed command reports its error line, not a later warning (R8)', async () => {
  const f = fake({ code: 101, out: 'test heap::grows ... FAILED\nerror: test failed, to rerun pass `--lib`\nwarning: `example-loader` (lib test) generated 1 warning\n' });
  const ad = createCommandAdapter({ spawn: f.spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  await assert.rejects(ad.run({ task: ALLOWED[0], cwd: '/p', signal: sig(), onLine() {} }), /^Error: exit code 101: error: test failed, to rerun pass `--lib`$/);
  const g = fake({ code: 2, out: 'step one\nstep two\n' });
  const ad2 = createCommandAdapter({ spawn: g.spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  await assert.rejects(ad2.run({ task: ALLOWED[0], cwd: '/p', signal: sig(), onLine() {} }), /^Error: exit code 2: step two$/, 'no error line: the last line');
});

// 6 Dec, job aa7aa00f: cargo's stdout ended "finished in 0.31s" without a newline yet, stderr then
// wrote "error: test failed", and the shared line buffer joined them: "...0.31serror: test failed".
test('stdout and stderr keep their own partial lines', async () => {
  const lines = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 77;
    setImmediate(() => {
      child.stdout.write('test result: FAILED. finished in 0.31s');
      setImmediate(() => {
        child.stderr.end('error: test failed, to rerun pass `-p xtask`\n');
        child.stdout.end('\n');
        setTimeout(() => child.emit('close', 101), 5);
      });
    });
    return child;
  };
  const ad = createCommandAdapter({ spawn, loadAllowed: () => ALLOWED, platform: 'win32' });
  await assert.rejects(ad.run({ task: ALLOWED[0], cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) }), (e) => /^exit code 101: /.test(e.message) && !/0\.31serror/.test(e.message));
  assert.deepStrictEqual(lines.sort(), ['error: test failed, to rerun pass `-p xtask`', 'test result: FAILED. finished in 0.31s']);
});
