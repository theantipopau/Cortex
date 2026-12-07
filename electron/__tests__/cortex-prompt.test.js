'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cortexPrompt, cortexMarkdown } = require('../workers');
const { READY_MESSAGE, writeCortexPrompt, writeCopilotPointer } = require('../cortex-prompt');
const MODEL_GUIDE = require('../../shared/model-guide.json').models;

const markdown = () => cortexMarkdown(true, 'Alex');

test('writes the full prompt as readable Markdown and adds the exact gitignore entry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-prompt-'));
  const file = writeCortexPrompt(root, markdown());
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.trimEnd().split('\n');
  assert.equal(file, path.join(root, '.cortex', 'CORTEX.md'));
  assert.equal(text, markdown());
  assert.match(text, /^# Cortex\n\n## Role\n/m);
  assert.ok(lines.length > 40, `expected more than 40 lines, got ${lines.length}`);
  assert.ok(lines.every((line) => line.length <= 200), 'no line may exceed 200 characters');
  assert.ok(lines.filter((line) => line && !line.startsWith('#')).every((line) => line.length <= 100), 'prose lines must be 100 characters or less');
  const body = lines.filter((line) => line && !line.startsWith('#')).join(' ').replace(/\s+/g, ' ').trim();
  assert.equal(body, cortexPrompt('Alex'), 'Markdown adds headings and wrapping without changing the prompt text');
  assert.ok(body.endsWith('next step or question.'));
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\.cortex\/CORTEX\.md$/m);
  assert.deepEqual(fs.readdirSync(path.join(root, '.cortex')).filter((n) => n.endsWith('.tmp')), []);
  assert.match(text, /## Availability/);
  assert.match(text, /## Your own work/);
  assert.match(text, /## Reporting/);
  for (const name of ['Gemini 4 Argon', 'GPT-6.1 Sol', 'GPT-6.1 Terra']) {
    assert.ok(!text.includes(name), `generated prompt mentions ${name}`);
    assert.ok(!MODEL_GUIDE.some((m) => m.name === name), `model guide lists ${name}`);
  }
});

test('keeps the neutral default and does not overwrite an existing gitignore entry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-prompt-'));
  fs.writeFileSync(path.join(root, '.gitignore'), '.cortex/\nnode_modules\n');
  writeCortexPrompt(root, cortexMarkdown(true));
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), '.cortex/\nnode_modules\n');
  assert.ok(READY_MESSAGE.length <= 300, String(READY_MESSAGE.length));
  assert.match(READY_MESSAGE, /Read \.cortex\/CORTEX\.md/);
  const neutral = cortexPrompt();
  assert.match(neutral, /the user's advisor/);
  assert.doesNotMatch(neutral, /\bMatt\b/);
});

test('Copilot pointer is idempotent and preserves an existing instructions file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-copilot-'));
  fs.mkdirSync(path.join(root, '.github'));
  fs.writeFileSync(path.join(root, '.github', 'copilot-instructions.md'), 'Project rules\n');
  writeCopilotPointer(root);
  writeCopilotPointer(root);
  const text = fs.readFileSync(path.join(root, '.github', 'copilot-instructions.md'), 'utf8');
  assert.match(text, /Project rules/);
  assert.strictEqual((text.match(/<!-- cortex:instructions -->/g) || []).length, 1);
  assert.match(text, /Read \.cortex\/CORTEX\.md/);
});