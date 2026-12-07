'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApprovedCommands } = require('../powers');
const { loadAllowedCommands, allowedCommandsStatus, writeAllowedCommands, claudePowerArgs, findBlenderMcp, findBlenderRegistration, findUnrealMcp, findUnrealRegistration, findFreebuffConnectors, validatePowers, workerPowers } = require('../powers');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'powers-'));
const val = (a, f) => a[a.indexOf(f) + 1];
const split = (s) => s.split(',');

test('shell power adds git status/diff/log and each allowed command as Bash(<cmd>:*)', () => {
  const a = claudePowerArgs({ mode: 'edit', powers: ['shell'], allowedCommands: ['npm test', 'node --test'] });
  const allowed = split(val(a, '--allowedTools'));
  for (const r of ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(npm test:*)', 'Bash(node --test:*)']) assert.ok(allowed.includes(r), r);
  assert.ok(split(val(a, '--tools')).includes('Bash'));
});

test('shell power keeps denying destructive commands and PowerShell', () => {
  const a = claudePowerArgs({ mode: 'edit', powers: ['shell'], allowedCommands: [] });
  const denied = split(val(a, '--disallowedTools'));
  assert.ok(!denied.includes('Bash'));
  for (const r of ['git commit', 'git push', 'git reset', 'git checkout', 'rm', 'del', 'rmdir', 'Remove-Item', 'move', 'mv']) assert.ok(denied.includes(`Bash(${r}:*)`), r);
  assert.ok(denied.includes('PowerShell'));
});

test('no powers: unchanged baseline (Bash denied, no mcp-config)', () => {
  const a = claudePowerArgs({ mode: 'read', powers: [], allowedCommands: [] });
  assert.strictEqual(val(a, '--tools'), 'Read,Glob,Grep');
  assert.strictEqual(val(a, '--allowedTools'), 'Read,Glob,Grep');
  assert.strictEqual(val(a, '--disallowedTools'), 'Edit,Write,MultiEdit,Bash,NotebookEdit,PowerShell,Task,Agent,WebFetch,WebSearch');
  assert.ok(a.includes('--strict-mcp-config'));
  assert.ok(!a.includes('--mcp-config'));
  assert.strictEqual(val(a, '--setting-sources'), 'user');
});

test('allowed-commands entries with shell metacharacters are dropped', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, '.cortex'));
  const bad = ['a; b', 'a | b', 'a & b', 'a `x`', 'a $(x)', 'a\nb', 'a > f', 'a < f', 'a (b)', '', 5];
  fs.writeFileSync(path.join(d, '.cortex', 'allowed-commands.json'), JSON.stringify(['npm test', ...bad, ' pytest ']));
  assert.deepStrictEqual(loadAllowedCommands(d), ['npm test', 'pytest']);
});

test('allowed-commands: missing or invalid file gives []', () => {
  const d = tmp();
  assert.deepStrictEqual(loadAllowedCommands(d), []);
  fs.mkdirSync(path.join(d, '.cortex'));
  fs.writeFileSync(path.join(d, '.cortex', 'allowed-commands.json'), '{nope');
  assert.deepStrictEqual(loadAllowedCommands(d), []);
  fs.writeFileSync(path.join(d, '.cortex', 'allowed-commands.json'), '{"a":1}');
  assert.deepStrictEqual(loadAllowedCommands(d), []);
});

test('a malformed allow-list is visible with a line and column, and a Windows path round-trips', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, '.cortex'));
  const file = path.join(d, '.cortex', 'allowed-commands.json');
  fs.writeFileSync(file, '[\n  "Tools\\Validation\\validate_all.cmd"\n]');
  const bad = allowedCommandsStatus(d);
  assert.strictEqual(bad.exists, true);
  assert.deepStrictEqual(bad.commands, []);
  assert.match(bad.error, /line 2[, ]+column \d+/i);
  assert.match(bad.hint, /shell/);
  fs.writeFileSync(file, '{"a":1}');
  const shape = allowedCommandsStatus(d);
  assert.strictEqual(shape.exists, true);
  assert.match(shape.error, /expected a JSON array/);
  const saved = writeAllowedCommands(d, ['Tools\\Validation\\validate_all.cmd']);
  assert.deepStrictEqual(saved.commands, ['Tools\\Validation\\validate_all.cmd']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), ['Tools\\Validation\\validate_all.cmd']);
  assert.strictEqual(allowedCommandsStatus(d).error, null);
});

test('allowed commands show which entries resolve to a real project file', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, '.cortex'));
  fs.mkdirSync(path.join(d, 'Tools', 'Validation'), { recursive: true });
  fs.writeFileSync(path.join(d, 'Tools', 'Validation', 'validate_all.cmd'), '@echo off\r\n');
  fs.writeFileSync(path.join(d, '.cortex', 'allowed-commands.json'), JSON.stringify([
    'Tools/Validation/validate_all.cmd',
    'Tools/Validation/missing.cmd',
  ]));
  const s = allowedCommandsStatus(d);
  assert.strictEqual(s.exists, true);
  assert.deepStrictEqual(s.commands, ['Tools/Validation/validate_all.cmd', 'Tools/Validation/missing.cmd']);
  assert.strictEqual(s.entries[0].resolves, true);
  assert.strictEqual(s.entries[0].file, path.join(d, 'Tools', 'Validation', 'validate_all.cmd'));
  assert.strictEqual(s.entries[1].resolves, false);
  assert.strictEqual(s.entries[1].file, null);
});

test('saving allowed commands uses the shell sanitizer and reports rejected entries', () => {
  const d = tmp();
  const s = writeAllowedCommands(d, [' Tools/Validation/validate_all.cmd ', 'bad; rm -rf /', 'node x.js']);
  assert.deepStrictEqual(s.commands, ['Tools/Validation/validate_all.cmd']);
  assert.deepStrictEqual(s.rejected.map((x) => x.reason), ['contains a shell metacharacter', 'starts with a blocked interpreter or bare git']);
  assert.strictEqual(s.exists, true);
  assert.strictEqual(loadAllowedCommands(d).length, 1);
});

test('blender and unreal powers allow their mcp tools and pass the per-job config', () => {
  const a = claudePowerArgs({ mode: 'read', powers: ['blender', 'unreal'], allowedCommands: [], mcpConfigPath: '/u/job.json', mcpKeys: ['blender', 'unreal-mcp'] });
  assert.strictEqual(val(a, '--mcp-config'), '/u/job.json');
  assert.ok(a.includes('--strict-mcp-config'));
  const allowed = split(val(a, '--allowedTools'));
  assert.ok(allowed.includes('mcp__blender__*'));
  assert.ok(allowed.includes('mcp__unreal-mcp__*'));
});

test('capture/image powers only add read access to .cortex/', () => {
  const base = claudePowerArgs({ mode: 'read', powers: [], allowedCommands: [] });
  const a = claudePowerArgs({ mode: 'read', powers: ['capture', 'image'], allowedCommands: [] });
  assert.strictEqual(val(a, '--tools'), val(base, '--tools'));
  assert.strictEqual(val(a, '--disallowedTools'), val(base, '--disallowedTools'));
  assert.deepStrictEqual(split(val(a, '--allowedTools')).filter((x) => !split(val(base, '--allowedTools')).includes(x)), ['Read(.cortex/**)']);
});

test('validatePowers: unknown power, non-array, and unsupported worker/power combos throw', () => {
  assert.throws(() => validatePowers('claude-sonnet', ['nope']), /unknown power/);
  assert.throws(() => validatePowers('claude-sonnet', 'shell'), /array/);
  assert.throws(() => validatePowers('antigravity', ['blender']), /antigravity does not support/);
  assert.deepStrictEqual(validatePowers('freebuff', ['shell']), ['shell']);
  assert.throws(() => validatePowers('codex', ['unreal']), /codex does not support/);
  assert.throws(() => validatePowers('codex', ['blender']), /codex does not support/);
  assert.deepStrictEqual(validatePowers('antigravity', ['capture', 'image', 'capture']), ['capture', 'image']);
  assert.deepStrictEqual(validatePowers('claude-sonnet', ['blender', 'unreal', 'shell']), ['blender', 'unreal', 'shell']);
  assert.deepStrictEqual(validatePowers('codex', ['shell']), ['shell']);
  assert.throws(() => validatePowers('freebuff', ['unreal']), /freebuff does not support/);
  assert.throws(() => validatePowers('claude-haiku', ['blender']), /claude-haiku does not support/);
  assert.ok(!workerPowers('freebuff').includes('unreal'));
  assert.deepStrictEqual(validatePowers('claude-haiku', undefined), []);
  assert.ok(workerPowers('codex').includes('shell'));
});

test('findBlenderMcp copies command and args only from the first config with a blender key', () => {
  const d = tmp();
  const f1 = path.join(d, 'a.json');
  const f2 = path.join(d, 'b.json');
  fs.writeFileSync(f1, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  fs.writeFileSync(f2, JSON.stringify({ mcpServers: { 'My-Blender': { command: 'uvx', args: ['mcp-for-blender'], env: { TOKEN: 's' } } } }));
  assert.deepStrictEqual(findBlenderMcp({ files: [path.join(d, 'none.json'), f1, f2] }), { command: 'uvx', args: ['mcp-for-blender'] });
  assert.strictEqual(findBlenderMcp({ files: [f1] }), null);
});

test('findUnrealMcp accepts only a loopback http server from the project .mcp.json, drops headers and query', () => {
  const d = tmp();
  const write = (s) => fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: s }));
  assert.strictEqual(findUnrealMcp(d), null);
  write({ x: { command: 'a' }, 'unreal-mcp': { type: 'http', url: 'http://127.0.0.1:8000/mcp?key=s', headers: { Authorization: 'z' } } });
  assert.deepStrictEqual(findUnrealMcp(d), { key: 'unreal-mcp', def: { type: 'http', url: 'http://127.0.0.1:8000/mcp' } });
  write({ Unreal: { command: 'c', args: ['1'] } }); // a command server from the project would run arbitrary code
  assert.strictEqual(findUnrealMcp(d), null);
  write({ unreal: { type: 'http', url: 'http://evil.example/mcp' } });
  assert.strictEqual(findUnrealMcp(d), null);
  write({ 'unreal,Read(//C:/**)': { type: 'http', url: 'http://127.0.0.1:8000/mcp' } });
  assert.strictEqual(findUnrealMcp(d), null);
});

test('hardening: bad MCP keys throw, interpreters and bare git are dropped from allowed commands, git -C is denied', () => {
  assert.throws(() => claudePowerArgs({ mode: 'read', mcpKeys: ['a,Read(//C:/**)'], mcpConfigPath: 'x' }), /invalid MCP server name/);
  const d = tmp();
  fs.mkdirSync(path.join(d, '.cortex'));
  fs.writeFileSync(path.join(d, '.cortex', 'allowed-commands.json'), JSON.stringify(['npm test', 'node x.js', 'git', 'python.exe -c 1', 'powershell']));
  assert.deepStrictEqual(loadAllowedCommands(d), ['npm test']);
  const a = claudePowerArgs({ mode: 'edit', powers: ['shell'] });
  assert.match(a[a.indexOf('--disallowedTools') + 1], /Bash\(git -C:\*\)/);
  assert.match(a[a.indexOf('--disallowedTools') + 1], /Bash\(git diff --output:\*\)/);
});

test('only claude-sonnet takes editor powers; freebuff keeps shell and capture', () => {
  const { workerPowers, validatePowers } = require('../powers');
  assert.deepStrictEqual(workerPowers('freebuff'), ['shell', 'capture', 'image']);
  assert.deepStrictEqual(validatePowers('freebuff', ['shell']), ['shell']);
  for (const id of ['claude-haiku', 'freebuff', 'codex', 'copilot', 'antigravity']) assert.ok(!workerPowers(id).includes('unreal') && !workerPowers(id).includes('blender'), id);
  assert.ok(workerPowers('claude-sonnet').includes('unreal') && workerPowers('claude-sonnet').includes('blender'));
});

test('a missing allowed-commands.json is a visible shell limit; a valid list is loaded', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { allowedCommandsStatus, writeAllowedCommands } = require('../powers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allowed-'));
  const missing = allowedCommandsStatus(dir);
  assert.strictEqual(missing.exists, false);
  assert.match(missing.hint, /no allowed-commands\.json/);
  assert.strictEqual(missing.limited, true);
  writeAllowedCommands(dir, ['Tools/run_validators.cmd']);
  const ok = allowedCommandsStatus(dir);
  assert.strictEqual(ok.exists, true);
  assert.deepStrictEqual(ok.commands, ['Tools/run_validators.cmd']);
  assert.strictEqual(ok.hint, null);
});

test('Blender registration reads the current Claude-Data config and tolerates an appended fragment', () => {
  const d = tmp();
  const f = path.join(d, 'claude_desktop_config.json');
  fs.writeFileSync(f, JSON.stringify({ mcpServers: { other: { command: 'x' } } })
    + JSON.stringify({ mcpServers: { Blender: { command: 'uvx', args: ['--python', '3.11', 'mcp-for-blender'] } } }) + '}');
  const r = findBlenderRegistration({ files: [f] });
  assert.strictEqual(r.state, 'configured');
  assert.deepStrictEqual(r.def, { command: 'uvx', args: ['--python', '3.11', 'mcp-for-blender'] });
  assert.deepStrictEqual(findBlenderMcp({ files: [f] }), r.def);
  assert.strictEqual(findBlenderRegistration({ files: [path.join(d, 'missing.json')] }).state, 'missing');
  fs.writeFileSync(f, '{ definitely not json');
  assert.strictEqual(findBlenderRegistration({ files: [f] }).state, 'invalid');
});

test('Blender registration recovers an mcpServers block appended without a comma', () => {
  const d = tmp();
  const f = path.join(d, 'claude_desktop_config.json');
  fs.writeFileSync(f, `{
  "coworkUserFiles": [],
  "selectedProjects": {}
  {
    "mcpServers": {
      "blender": { "command": "uvx", "args": ["--python", "3.11", "mcp-for-blender"] },
      "unreal": { "type": "http", "url": "http://127.0.0.1:8000/mcp" }
    }
  }
}
`);
  const r = findBlenderRegistration({ files: [f] });
  assert.strictEqual(r.state, 'configured');
  assert.deepStrictEqual(r.def, { command: 'uvx', args: ['--python', '3.11', 'mcp-for-blender'] });
  assert.match(r.warning, /malformed Claude config/);
  assert.match(r.warning, /Claude Desktop may not load/);
});

test('conflicting recovered Blender definitions fail closed instead of choosing one', () => {
  const d = tmp();
  const f = path.join(d, 'claude_desktop_config.json');
  fs.writeFileSync(f, JSON.stringify({ mcpServers: {
    blender: { command: 'uvx', args: ['one'] },
    'blender-alt': { command: 'uvx', args: ['two'] },
  } }) + '}');
  const r = findBlenderRegistration({ files: [f] });
  assert.strictEqual(r.state, 'ambiguous');
  assert.match(r.reason, /will not choose one/);
  assert.strictEqual(findBlenderMcp({ files: [f] }), null);
});

test('Unreal registration distinguishes missing, invalid and configured project files', () => {
  const d = tmp();
  assert.strictEqual(findUnrealRegistration(null).state, 'missing');
  assert.match(findUnrealRegistration(null).reason, /No project loaded/);
  assert.strictEqual(findUnrealRegistration(d).state, 'missing');
  fs.writeFileSync(path.join(d, '.mcp.json'), '{ bad');
  assert.strictEqual(findUnrealRegistration(d).state, 'invalid');
  fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { unreal: { command: 'run-me' } } }));
  assert.strictEqual(findUnrealRegistration(d).state, 'invalid');
  fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { unreal: { type: 'http', url: 'http://127.0.0.1:8000/mcp' } } }));
  assert.strictEqual(findUnrealRegistration(d).state, 'configured');
  fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: {
    unreal: { type: 'http', url: 'http://127.0.0.1:8000/mcp' },
    'unreal-alt': { type: 'http', url: 'http://127.0.0.1:8001/mcp' },
  } }));
  assert.strictEqual(findUnrealRegistration(d).state, 'ambiguous');
  assert.strictEqual(findUnrealMcp(d), null);
});

test('Freebuff connectors come from its own approved registry, not a Claude config', () => {
  const d = tmp();
  const f = path.join(d, 'mcp.json');
  fs.writeFileSync(f, JSON.stringify({ servers: {
    a: { enabled: true, configKey: 'unreal-mcp', allowedTools: ['unreal_a'] },
    b: { enabled: true, configKey: 'blender', allowedTools: ['blender_a', 'blender_b'] },
    c: { enabled: false, configKey: 'unreal-mcp' },
  } }));
  const r = findFreebuffConnectors({ file: f });
  assert.strictEqual(r.state, 'configured');
  assert.deepStrictEqual(r.connectors.map((c) => [c.configKey, c.tools.length]), [['unreal-mcp', 1], ['blender', 2]]);
  assert.strictEqual(findFreebuffConnectors({ file: path.join(d, 'none.json') }).state, 'missing');
});

test('mcp:<name> powers: Claude workers only, servers from the project .mcp.json, secrets never copied', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { validatePowers, listProjectMcp, findProjectMcp } = require('../powers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: {
    'unreal-mcp': { url: 'http://127.0.0.1:8000/mcp' },
    github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: 'ghp_secret', LOG_LEVEL: 'info' } },
    docs: { url: 'https://example.com/mcp?key=abc' },
  } }));
  assert.deepStrictEqual(listProjectMcp(dir), ['docs', 'github']);
  const gh = findProjectMcp(dir, 'github');
  assert.deepStrictEqual(gh.env, { LOG_LEVEL: 'info' });
  assert.doesNotMatch(JSON.stringify(gh), /ghp_secret/);
  assert.strictEqual(findProjectMcp(dir, 'docs').url, 'https://example.com/mcp');
  assert.strictEqual(findProjectMcp(dir, 'unreal-mcp'), null, 'unreal has its own power');
  assert.deepStrictEqual(validatePowers('claude-sonnet', ['mcp:github', 'shell', 'mcp:github']), ['mcp:github', 'shell']);
  assert.throws(() => validatePowers('freebuff', ['mcp:github']), /does not support MCP powers/);
  assert.throws(() => validatePowers('claude-haiku', ['mcp:../x']), /invalid MCP power/);
  assert.throws(() => validatePowers('claude-haiku', ['mcp:unreal-mcp']), /own powers/);
});

const { copyDef, placeholderVars, protectedPaths } = require('../powers');

test('copyDef keeps placeholder secrets, drops literal ones', () => {
  assert.deepStrictEqual(copyDef({ command: 'npx', args: ['x'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}', API_KEY: 'sk-live' } }),
    { command: 'npx', args: ['x'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } });
  assert.deepStrictEqual(copyDef({ url: 'https://h/mcp', headers: { Authorization: 'Bearer ${H_TOKEN}' } }),
    { type: 'http', url: 'https://h/mcp', headers: { Authorization: 'Bearer ${H_TOKEN}' } });
  assert.deepStrictEqual(copyDef({ url: 'https://h/mcp', headers: { Authorization: 'Bearer abc' } }), { type: 'http', url: 'https://h/mcp' });
});

test('placeholderVars lists env and header vars', () => {
  assert.deepStrictEqual(placeholderVars({ env: { A: '${B_KEY}' }, headers: { X: '${A_TOK}' } }), ['A_TOK', 'B_KEY']);
  assert.deepStrictEqual(placeholderVars({ command: 'x' }), []);
});

test('protectedPaths guards MCP install files', () => {
  assert.ok(protectedPaths([]).includes('.mcp.json'));
  assert.ok(protectedPaths([]).includes('.cortex/installed-mcp.json'));
});

test('copyDef keeps empty-default placeholders, drops non-empty defaults', () => {
  assert.deepStrictEqual(copyDef({ command: 'n', env: { A_TOKEN: '${A_TOKEN:-}', B_TOKEN: '${B_TOKEN:-sk-live}' } }), { command: 'n', args: [], env: { A_TOKEN: '${A_TOKEN:-}' } });
  assert.deepStrictEqual(copyDef({ url: 'https://h/mcp', headers: { Authorization: 'Bearer ${H_TOKEN:-}' } }).headers, { Authorization: 'Bearer ${H_TOKEN:-}' });
  assert.deepStrictEqual(placeholderVars({ env: { A: '${A_TOKEN:-}' }, headers: { X: 'Bearer ${H_TOKEN:-}' } }), ['A_TOKEN', 'H_TOKEN']);
});

const allowFile = (d, list) => {
  fs.mkdirSync(path.join(d, '.cortex'), { recursive: true });
  fs.writeFileSync(path.join(d, '.cortex', 'allowed-commands.json'), JSON.stringify(list));
};

test('a command added outside Settings is unapproved', () => {
  const d = tmp();
  allowFile(d, ['npm test', 'Tools/deploy.cmd']);
  assert.deepStrictEqual(allowedCommandsStatus(d, { approved: ['npm test'] }).unapproved, ['Tools/deploy.cmd']);
});

test('case and slash differences are not unapproved', () => {
  const d = tmp();
  allowFile(d, ['tools\run.cmd']);
  assert.deepStrictEqual(allowedCommandsStatus(d, { approved: ['Tools/run.cmd'] }).unapproved, []);
});

test('with no record yet nothing is unapproved', () => {
  const d = tmp();
  allowFile(d, ['npm test', 'Tools/deploy.cmd']);
  assert.deepStrictEqual(allowedCommandsStatus(d).unapproved, []);
  assert.deepStrictEqual(allowedCommandsStatus(d, { approved: undefined }).unapproved, []);
});

test('the approved store keeps 50 projects and drops the oldest first', () => {
  let v = null;
  const approved = createApprovedCommands({ get: () => v, set: (x) => { v = x; } });
  assert.strictEqual(approved.get('C:/p0'), undefined);
  for (let i = 0; i < 51; i++) approved.set(`C:/p${i}`, [`cmd ${i}`]);
  assert.strictEqual(Object.keys(v).length, 50);
  assert.strictEqual(approved.get('C:/p0'), undefined);
  assert.deepStrictEqual(approved.get('C:/p50'), ['cmd 50']);
  approved.set('C:/p1', ['again']);
  approved.set('C:/new', []);
  assert.deepStrictEqual(approved.get('C:/p1'), ['again'], 'a re-approved project is the newest again');
  assert.strictEqual(approved.get('C:/p2'), undefined);
  assert.deepStrictEqual(approved.get('C:/new'), []);
});
