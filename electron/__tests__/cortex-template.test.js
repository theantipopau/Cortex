'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cortexMarkdown } = require('../workers');

const ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATE = path.join(ROOT, 'docs', 'cortex-prompt-v2.md');
const source = fs.readFileSync(TEMPLATE, 'utf8');
const lines = source.split(/\r?\n/);

test('the prompt template is neutral and carries no personal name', () => {
  assert.doesNotMatch(source, /\bMatt\b/);
  assert.doesNotMatch(source, /\bhis\b/i);
  assert.match(source, /\{userName\}/);
  assert.doesNotMatch(source, /\{userName\}'s/);
});

test('the template heading and first section match the contract', () => {
  assert.equal(lines[0], '# Cortex');
  assert.equal(lines.find((line) => line.startsWith('## ')), '## Hard rules');
  const hard = lines.indexOf('## Hard rules');
  assert.ok(hard > 0);
  assert.match(lines[hard + 1], /^1\. .*list_workers/);
});

test('the template carries the same-CLI, editor and shell handoff rules', () => {
  const prose = source.replace(/\s+/g, ' ');
  for (const rule of [
    'A worker session is separate from you. You may delegate to a worker on the same CLI as your engine (for example a freebuff worker while you run on Freebuff). Never hand off the exact task you are currently holding.',
    'Never launch, drive or script Unreal Editor or Blender yourself. Editor and PIE work always goes to a worker with the unreal or blender power.',
    'Long test runs, polling and builds go to a worker with the shell power. Do not poll or sleep in your own turn.',
  ]) assert.ok(prose.includes(rule), rule);
  assert.doesNotMatch(prose, /Never delegate to the engine you are running on/);
});

test('template and generated prompt lines have no trailing whitespace', () => {
  assert.deepEqual(lines.filter((line) => /[ \t]+$/.test(line)), []);
  const generated = cortexMarkdown(true).split(/\r?\n/);
  assert.deepEqual(generated.filter((line) => /[ \t]+$/.test(line)), []);
});
