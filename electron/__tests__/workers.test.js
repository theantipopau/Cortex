'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ADVISOR_NAME, loadWorkers, enabledWorkers, advisorSpec, cortexPrompt, cortexMarkdown } = require('../workers.js');
const MODEL_GUIDE = require('../../shared/model-guide.json').models;

const DEFAULT = path.join(__dirname, '..', 'workers.default.json');
const tmpFile = (obj) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'workers-test-')), 'w.json');
  fs.writeFileSync(f, JSON.stringify(obj));
  return f;
};
const good = { id: 'x', label: 'X', launch: { command: 'x', args: [] }, completion: 'idle', strengths: ['s'], enabled: true };

test('loads the default entries including Groq and Copilot', () => {
  const { workers, errors } = loadWorkers(DEFAULT);
  assert.deepEqual(errors, []);
  assert.deepEqual(workers.map((w) => w.id), ['claude-sonnet', 'claude-haiku', 'antigravity', 'groq', 'zai', 'alibaba', 'copilot', 'freebuff', 'codex', 'local-llm']);
  const s = workers.find((w) => w.id === 'claude-sonnet');
  assert.deepEqual(s.launch.args, ['--model', 'sonnet', '--effort', 'medium', '--strict-mcp-config']);
});

test('codex is enabled as Codex (GPT-5.6 Terra)', () => {
  const c = loadWorkers(DEFAULT).workers.find((w) => w.id === 'codex');
  assert.equal(c.enabled, true);
  assert.equal(c.label, 'Codex (GPT-5.6 Terra)');
  assert.equal(c.model, 'gpt-5.6-terra');
  assert.deepEqual(c.strengths, ['Backend', 'General coding']);
});

test('the supported forward engine order includes copilot before freebuff', () => {
  const { ENGINES } = require('../workers');
  assert.deepStrictEqual(ENGINES, ['claude-fable', 'claude', 'claude-sonnet', 'copilot', 'freebuff', 'codex']);
});

// 14 Nov: local-llm is enabled by default now that it runs over llama-server's HTTP API.
test('enabledWorkers includes Groq, Z.AI, Copilot and local-llm, excludes Alibaba', () => {
  const ids = enabledWorkers(loadWorkers(DEFAULT).workers).map((w) => w.id);
  assert.equal(ids.length, 9);
  assert.ok(ids.includes('local-llm'));
  assert.ok(!ids.includes('alibaba'));
  assert.ok(ids.includes('codex'));
  assert.ok(ids.includes('groq') && ids.includes('zai') && ids.includes('copilot'));
});

test('entry with unknown completion value is skipped and reported in errors', () => {
  const { workers, errors } = loadWorkers(tmpFile([good, { ...good, id: 'bad', completion: 'nope' }]));
  assert.deepEqual(workers.map((w) => w.id), ['x']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /bad/);
});

test('entry missing launch.command is skipped', () => {
  const { workers, errors } = loadWorkers(tmpFile([good, { ...good, id: 'nocmd', launch: { args: [] } }]));
  assert.deepEqual(workers.map((w) => w.id), ['x']);
  assert.equal(errors.length, 1);
});

test('missing file returns the defaults-less empty list with an error, never throws', () => {
  const r = loadWorkers(path.join(os.tmpdir(), 'does-not-exist-workers.json'));
  assert.deepEqual(r.workers, []);
  assert.equal(r.errors.length, 1);
});

test('advisorSpec().label === ADVISOR_NAME', () => {
  const a = advisorSpec();
  assert.equal(ADVISOR_NAME, 'Cortex');
  assert.equal(a.label, ADVISOR_NAME);
  assert.equal(a.id, 'cortex');
  assert.equal(a.completion, 'hook');
  assert.deepEqual(a.launch.args.slice(0, 6), ['--model', 'opus', '--effort', 'medium', '--name', ADVISOR_NAME]);
  const i = a.launch.args.indexOf('--append-system-prompt');
  assert.ok(i > 0 && /You are Cortex/.test(a.launch.args[i + 1]));
  assert.ok(!a.launch.args[i + 1].includes('"'), 'no double quotes in the prompt (Windows argv quoting)');
});

test('the prompt renders the configured user name and remains valid Markdown', () => {
  const alex = cortexPrompt('Alex');
  const neutral = cortexPrompt();
  assert.match(alex, /You are Cortex, Alex's advisor/);
  assert.match(neutral, /You are Cortex, the user's advisor/);
  assert.doesNotMatch(neutral, /\bMatt\b/);
  assert.ok(alex.endsWith('Reporting to Alex: keep it short: what you delegated and to whom, what came back, what is verified, what is not, and the next step or question.'));
  const md = cortexMarkdown(true, 'Alex');
  assert.ok(md.split('\n').length > 40);
  assert.ok(md.split('\n').every((line) => line.length <= 100), 'wrapped at 100 characters');
  assert.match(md, /## Role/);
  assert.match(md, /## Availability/);
  assert.match(md, /## Your own work/);
  assert.match(md, /## Reporting/);
  assert.doesNotMatch(md, /\bundefined\b/);
});

test('the prompt and model guide do not advertise unavailable premium models', () => {
  const names = ['Gemini 4 Argon', 'GPT-6.1 Sol', 'GPT-6.1 Terra'];
  const prompt = cortexPrompt('Alex');
  for (const name of names) {
    assert.ok(!prompt.includes(name), `prompt mentions ${name}`);
    assert.ok(!MODEL_GUIDE.some((m) => m.name === name), `model guide lists ${name}`);
  }
});

test('CORTEX.md prefers wait_jobs over polling and stays within the prose bounds', () => {
  const rule = 'Prefer wait_jobs for short confirmations. Do not repeatedly poll job_status while a worker is running.';
  const md = cortexMarkdown(true, 'Alex');
  assert.ok(md.replace(/\s+/g, ' ').includes(rule));
  for (const line of md.trimEnd().split('\n')) {
    assert.ok(line.length <= 100, `line is too long (${line.length}): ${line}`);
    assert.doesNotMatch(line, /\s$/);
  }
});

test('CORTEX.md states task creation, attribution and review limits', () => {
  const rules = [
    'create a task only for multi-step work or work with explicit acceptance criteria',
    'Pass taskId on every delegate call for that task, including retries',
    'You are the checker: when you checked every acceptance criterion against output you read, call task_accept yourself, in or outside an Autopilot run',
    'task_accept refuses critical warnings and tasks with no criteria: those stay for',
    'A failed, no_output or no_changes attempt is not a result to recommend accepting.',
  ];
  const prose = cortexMarkdown(true, 'Alex').replace(/\s+/g, ' ');
  for (const rule of rules) assert.ok(prose.includes(rule), rule);
  assert.ok(cortexPrompt('Alex').includes(rules[2]), 'the review limit is in the system prompt');
});

test('CORTEX.md states the Freebuff shell enforcement boundary', () => {
  const rule = 'Freebuff shell is advisory-only: its CLI executes commands itself, so the allow-list is a task instruction and a completion-time $ review, not pre-execution enforcement.';
  const md = cortexMarkdown(true, 'Alex');
  assert.ok(md.replace(/\s+/g, ' ').includes(rule));
  assert.ok(cortexPrompt('Alex').includes(rule));
});

test('CORTEX.md routes on live availability and keeps role guidance as preferences', () => {
  const RULE = 'Call list_workers once per wake, before your first delegate, and again after a delegate is refused; choose only from workers whose status is available. Never route to exhausted, cooldown or off workers.';
  const md = cortexMarkdown(true, 'Alex');
  const prose = md.replace(/\s+/g, ' ');
  assert.ok(prose.includes(RULE), 'the list_workers rule is present verbatim');
  assert.ok(cortexPrompt('Alex').includes(RULE), 'and in the system prompt');
  assert.match(prose, /Routing preferences/);
  assert.ok(!/Routing:/.test(prose), 'the fixed routing text is gone');
});

test('CORTEX.md allows same-CLI delegation and requires editor and shell handoffs', () => {
  const rules = [
    'A worker session is separate from you. You may delegate to a worker on the same CLI as your engine (for example a freebuff worker while you run on Freebuff). Never hand off the exact task you are currently holding.',
    'Never launch, drive or script Unreal Editor or Blender yourself. Editor and PIE work always goes to a worker with the unreal or blender power.',
    // 30 Nov spec change: allow-listed builds and tests go to run_command (no worker, no tokens); with Haiku
    // out of credit, Freebuff ran six build-and-test jobs of 10-15 minutes each on 29-30 Nov.
    'Allow-listed builds and test runs go to run_command,',
    'Polling, and commands that are not allow-listed, go to a worker with the shell power. Do not poll or sleep in your own turn.',
    'Run allow-listed builds, tests and validators with run_command: no worker and no tokens.',
  ];
  const prose = cortexMarkdown(true, 'Alex').replace(/\s+/g, ' ');
  for (const rule of rules) assert.ok(prose.includes(rule), rule);
  assert.doesNotMatch(prose, /Never delegate to the engine you are running on/);
  assert.match(prose, /## Editors and long runs/);
  assert.ok(cortexPrompt('Alex').replace(/\s+/g, ' ').includes(rules[0]), 'the same-CLI rule is in the system prompt');
});

test('claude-sonnet is a Cortex engine: cheaper model, same tools, continuity hint', () => {
  const a = advisorSpec({ engine: 'claude-sonnet', mcpConfig: 'c.json' });
  assert.deepEqual(a.launch.args.slice(0, 6), ['--model', 'sonnet', '--effort', 'medium', '--name', ADVISOR_NAME]);
  assert.ok(a.launch.args.includes('--mcp-config'));
  assert.equal(a.model, 'sonnet');
  const p = a.launch.args[a.launch.args.indexOf('--append-system-prompt') + 1];
  assert.ok(p.includes('plan.md') && p.includes('Sonnet'));
  assert.ok(!p.includes('"'));
});

test('no entry env contains a key matching /token|secret|key/i', () => {
  for (const w of [...loadWorkers(DEFAULT).workers, advisorSpec()]) {
    for (const k of Object.keys(w.launch.env || {})) assert.doesNotMatch(k, /token|secret|key/i);
  }
});

test('claude workers cannot load MCP servers (only Cortex drives the Unreal editor)', () => {
  for (const x of loadWorkers(DEFAULT).workers.filter((x) => x.launch.command === 'claude')) {
    assert.ok(x.launch.args.includes('--strict-mcp-config'), x.id);
  }
  assert.ok(!advisorSpec().launch.args.includes('--strict-mcp-config'));
});

test('advisor prompt: delegate wording only with mcpConfig', () => {
  const text = (a) => a.launch.args[a.launch.args.indexOf('--append-system-prompt') + 1];
  assert.ok(!/delegate/i.test(text(advisorSpec())));
  assert.ok(/cannot start any background work/.test(text(advisorSpec())));
  assert.ok(!advisorSpec().launch.args.includes('--mcp-config'));
  assert.ok(/delegate/.test(text(advisorSpec({ mcpConfig: 'c.json' }))));
});

test('advisor prompt covers files scope, summary results, retryOf and cooldown fallback', () => {
  const p = advisorSpec({ mcpConfig: 'c' }).launch.args[advisorSpec({ mcpConfig: 'c' }).launch.args.indexOf('--append-system-prompt') + 1];
  for (const w of ['files scope', 'full true', 'retryOf', 'coolingUntil', 'outOfScope']) assert.ok(p.includes(w), w);
  assert.ok(!p.includes('"'));
});

test('advisor prompt covers autopilot: run, plan, waits, notify, powers, pause rules, 7 sections', () => {
  const a = advisorSpec({ mcpConfig: 'c' });
  const p = a.launch.args[a.launch.args.indexOf('--append-system-prompt') + 1];
  for (const w of ['start_run', 'plan.md', 'wait_jobs', 'notify', 'blender', 'shell', 'capture', 'image', 'unreal', 'editorBusy', 'quota', 'connectors', 'Freebuff model', 'retry it with another model', 'commit or push', 'delete or move', 'outside the project', 'EXPECTED OUTCOME', 'MUST NOT DO', 'OUTPUT FORMAT', 'end your turn', 'wakes you', 'jobId']) assert.ok(p.includes(w), w);
  assert.ok(!p.includes('"'));
});
test('freebuff advisor uses trust-agents, the MCP token only in env, and a startup prompt', () => {
  let prepared = 0;
  const a = advisorSpec({ engine: 'freebuff', mcp: { url: 'http://127.0.0.1:9/mcp', token: 'SECRET123' }, userName: 'Alex', freebuff: { model: 'DeepSeek V4.1 Flash', prepare: () => { prepared += 1; } } });
  assert.strictEqual(a.launch.command, 'freebuff');
  assert.deepStrictEqual(a.launch.args, ['--trust-agents']);
  assert.strictEqual(a.launch.env.CORTEX_MCP_TOKEN, 'SECRET123');
  assert.ok(!JSON.stringify(a.launch.args).includes('SECRET123'));
  assert.ok(a.launch.initial.includes('You are Cortex'));
  assert.ok(!a.launch.initial.includes('"'));
  assert.ok(a.launch.initial.length <= 300);
  assert.ok(a.launch.promptFile.content.includes('You are Cortex'));
  assert.ok(a.launch.promptFile.content.replace(/\s+/g, ' ').trim().endsWith('next step or question.'));
  assert.strictEqual(a.model, 'DeepSeek V4.1 Flash');
  a.prepare('/work/one');
  assert.strictEqual(prepared, 1);
});

test('copilot advisor: claude-sonnet-5.5 model, env-only bearer token, and a config that interpolates the token', () => {
  const a = advisorSpec({ engine: 'copilot', mcp: { url: 'http://127.0.0.1:9/mcp', token: 'SECRET123' }, userName: 'Alex', copilotConfig: 'C:\\tmp\\copilot.json' });
  assert.strictEqual(a.launch.command, 'copilot');
  assert.ok(a.launch.args.includes('claude-sonnet-5.5'));
  assert.ok(a.launch.args.includes('--additional-mcp-config'));
  assert.ok(a.launch.args.every((x) => !x.includes('SECRET123')));
  assert.strictEqual(a.launch.env.CORTEX_MCP_TOKEN, 'SECRET123');
  assert.ok(a.launch.initial.includes('You are Cortex'));
  assert.ok(!a.launch.initial.includes('"'));
  assert.ok(a.launch.initial.length <= 300);
  assert.ok(a.launch.promptFile.content.replace(/\s+/g, ' ').trim().endsWith('next step or question.'));
});

test('routing makes Freebuff the default worker and Cortex the reviewer', () => {
  const p = cortexPrompt('Alex');
  assert.ok(p.includes('freebuff is the default worker, because Alex pays for it'));
  assert.ok(p.includes('independent reviewer of Freebuff and Claude work'));
  assert.ok(p.includes('claude-sonnet is the dedicated editor agent'));
  assert.ok(p.includes('blender and unreal (claude-sonnet only'));
  assert.ok(p.includes('You review every result before you report it or build on it'));
  assert.ok(!p.includes('simple or mechanical edits go to claude-haiku'));
});

// 28 Nov: Alex asked Cortex to lean on the other workers; 27 of 50 jobs that week went to Freebuff.
test('routing spreads reads, reviews and waves beyond Freebuff', () => {
  const p = cortexPrompt('Alex');
  assert.ok(p.includes('spread the load across every available worker'));
  assert.ok(p.includes('give at least one to a worker other than Freebuff'));
  assert.ok(p.includes('Reads, research and reviews go to the other free or included workers first'));
  assert.ok(p.includes('never by Freebuff itself'));
  assert.ok(!p.includes('Send it edits, fixes, research, doc work and reads'));
});

test('Cortex loads only the cortex MCP server, never the project .mcp.json', () => {
  for (const engine of ['claude', 'claude-sonnet']) {
    const args = advisorSpec({ engine, mcpConfig: 'c.json' }).launch.args;
    assert.ok(args.includes('--strict-mcp-config'), engine);
    assert.strictEqual(args[args.indexOf('--mcp-config') + 1], 'c.json');
  }
});

// 30 Nov: zai and groq reviews must name files, which the app attaches; without them they reviewed nothing.
test('routing tells Cortex to pass files to zai and groq reviews', () => {
  const prose = cortexPrompt('Alex').replace(/\s+/g, ' ');
  assert.ok(prose.includes('zai and groq cannot read the project: pass the files to review in the delegate files list'));
  assert.ok(prose.includes('a review sent without files reviews nothing'));
});

test('the Cortex pane loads its MCP tools up front; workers do not change', () => {
  for (const engine of ['claude', 'claude-sonnet']) {
    assert.equal(advisorSpec({ engine, mcpConfig: 'c.json' }).launch.env.ENABLE_TOOL_SEARCH, 'false');
  }
  for (const w of loadWorkers(DEFAULT).workers) {
    assert.ok(!(w.launch && w.launch.env && 'ENABLE_TOOL_SEARCH' in w.launch.env), w.id);
  }
});

// 3.1.6 token trim: Cortex runs quick checks as one command and sends diff and log reading to cheap workers.
test('the prompt sends diff and log reading to cheap workers', () => {
  const prose = cortexMarkdown(true, 'Alex').replace(/\s+/g, ' ');
  assert.ok(prose.includes('one combined shell command'));
  assert.ok(prose.includes('git diff --stat'));
  assert.ok(prose.includes('Groq or Z.AI'));
  assert.ok(cortexPrompt('Alex').includes('Groq or Z.AI'));
});

// 3.1.6: reviews go to every free reader, and training tiers get no private data.
test('the prompt names every free reader and keeps secrets off training tiers', () => {
  const { cortexPrompt } = require('../workers');
  const p = cortexPrompt();
  assert.match(p, /free read worker \(Groq, Z\.AI, Gemini, OpenRouter, Mistral, FreeLLMAPI\) with files attached/);
  assert.match(p, /Do not send secrets, credentials or private personal data to a worker with trains true\./);
});

test('Claude Cortex loads only the built-in tools it uses (3.1.7: 38k tokens a call)', () => {
  const { CORTEX_TOOLS } = require('../workers.js');
  for (const engine of ['claude', 'claude-sonnet']) {
    const args = advisorSpec({ engine, mcpConfig: 'c.json' }).launch.args;
    assert.equal(args[args.indexOf('--tools') + 1], CORTEX_TOOLS);
  }
  assert.equal(CORTEX_TOOLS, 'Bash,Read,Edit,Write,Grep,Glob,WebSearch,WebFetch');
  assert.ok(advisorSpec({ engine: 'claude' }).launch.args.includes('--tools'), 'also without the MCP server');
});

test('Claude Cortex skips user plugins and hooks but keeps project settings (19 Dec: 71k to 26k tokens on turn one)', () => {
  for (const engine of ['claude', 'claude-sonnet']) {
    for (const mcpConfig of ['c.json', undefined]) {
      const args = advisorSpec({ engine, mcpConfig }).launch.args;
      assert.equal(args[args.indexOf('--setting-sources') + 1], 'project,local', engine);
    }
  }
});

// 3.1.7 final review: Groq attachments were cut to 16,000 chars (R5) but the prompt still said 48 KB.
test('the Cortex prompt states the Groq attachment limit', () => {
  const { CORTEX_PROMPT } = require('../workers.js');
  assert.match(CORTEX_PROMPT, /up to 48 KB for zai and 16 KB for groq/);
});
