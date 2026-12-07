'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchSpec, quoteArg, commandLine } = require('../launch');

test('a .cmd with an adjacent real executable launches the executable', () => {
  const spec = launchSpec('C:\\tools\\worker.cmd', ['--check'], {
    platform: 'win32', exists: (p) => p === 'C:\\tools\\worker.exe',
  });
  assert.deepStrictEqual(spec, { command: 'C:\\tools\\worker.exe', args: ['--check'], viaShell: false });
});

test('an npm .cmd shim launches node with its real script and fixed args', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-shim-'));
  const shim = path.join(dir, 'freebuff-mcp.cmd');
  fs.writeFileSync(shim, '@ECHO off\r\nendLocal & "%_prog%"  "%dp0%\\node_modules\\freebuff-mcp\\dist\\src\\cli.js" %*\r\n');
  const script = path.win32.join(dir, 'node_modules', 'freebuff-mcp', 'dist', 'src', 'cli.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  const spec = launchSpec(shim, ['--version'], {
    platform: 'win32', exists: (p) => fs.existsSync(p), nodePath: 'C:\\node\\node.exe',
  });
  assert.strictEqual(spec.command, 'C:\\node\\node.exe');
  assert.deepStrictEqual(spec.args, [script, '--version']);
  assert.strictEqual(spec.viaShell, false);
});

test('another .cmd launches through cmd.exe with one quoted fixed command line', () => {
  const spec = launchSpec('C:\\Tools with space\\validate_all.cmd', ['arg one', 'a"b'], {
    platform: 'win32', exists: () => false, comspec: 'C:\\Windows\\cmd.exe',
  });
  assert.strictEqual(spec.command, 'C:\\Windows\\cmd.exe');
  assert.deepStrictEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.strictEqual(spec.args[3], '"C:\\Tools with space\\validate_all.cmd" "arg one" "a\\"b"');
  assert.strictEqual(spec.viaShell, true);
  assert.strictEqual(spec.windowsVerbatimArguments, true);
});

test('quotes are escaped and spaces stay inside one argument', () => {
  assert.strictEqual(quoteArg('a b'), '"a b"');
  assert.strictEqual(quoteArg('a"b'), '"a\\"b"');
  assert.strictEqual(commandLine('C:\\a b\\x.cmd', ['one two']), '"C:\\a b\\x.cmd" "one two"');
});

test('probeWorkers sends a .cmd probe through cmd.exe, never direct spawn', async () => {
  const { probeWorkers } = require('../job-adapters');
  const calls = [];
  const execFile = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(null, 'tool 1.0.0\n'); };
  const p = probeWorkers({
    execFile, resolve: (name) => 'C:/tools/' + name + '.cmd', exists: () => false,
    platform: 'win32', comspec: 'C:/Windows/cmd.exe', hasApiKey: () => true,
  });
  await p.ready;
  const freebuff = calls.find((c) => String(c.args[3] || '').includes('freebuff-mcp.cmd'));
  assert.ok(freebuff, 'freebuff probe was launched');
  assert.strictEqual(freebuff.cmd, 'C:/Windows/cmd.exe');
  assert.deepStrictEqual(freebuff.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(freebuff.args[3], /freebuff-mcp\.cmd" "--version"/);
  assert.strictEqual(freebuff.opts.windowsVerbatimArguments, true);
});
