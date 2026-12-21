'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listSkills, readSkill } = require('../skills');

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('skills other tools installed (.agents, .codex, .copilot) are listed; a Claude skill of the same name wins', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const claudeHome = path.join(home, '.claude');
  put(path.join(home, '.agents', 'skills', 'shared', 'SKILL.md'), '---\ndescription: From agents\n---\nAgents body');
  put(path.join(home, '.codex', 'skills', 'cx', 'SKILL.md'), '---\ndescription: From codex\n---\nCodex body');
  put(path.join(home, '.copilot', 'skills', 'cp', 'SKILL.md'), '---\ndescription: From copilot\n---\nCopilot body');
  put(path.join(home, '.agents', 'skills', 'dup', 'SKILL.md'), '---\ndescription: Agents copy\n---\nAgents dup');
  put(path.join(claudeHome, 'skills', 'dup', 'SKILL.md'), '---\ndescription: Claude copy\n---\nClaude dup');
  assert.deepStrictEqual(listSkills({ claudeHome }), [
    { name: 'cp', description: 'From copilot' },
    { name: 'cx', description: 'From codex' },
    { name: 'dup', description: 'Claude copy' },
    { name: 'shared', description: 'From agents' },
  ]);
  assert.strictEqual(readSkill('shared', { claudeHome }), 'Agents body');
  assert.strictEqual(readSkill('dup', { claudeHome }), 'Claude dup');
});

test('list_skills search keeps skills whose name or description has any of the words', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const claudeHome = path.join(home, '.claude');
  put(path.join(claudeHome, 'skills', 'pdf', 'SKILL.md'), '---\ndescription: Read PDF files\n---\nx');
  put(path.join(claudeHome, 'skills', 'xlsx', 'SKILL.md'), '---\ndescription: Spreadsheets\n---\nx');
  put(path.join(claudeHome, 'skills', 'docx', 'SKILL.md'), '---\ndescription: Word documents\n---\nx');
  assert.deepStrictEqual(listSkills({ claudeHome, search: 'SPREADSHEET pdf' }).map((s) => s.name), ['pdf', 'xlsx']);
  assert.strictEqual(listSkills({ claudeHome, search: '  ' }).length, 3);
});

test('the chat picker gets where each skill comes from; list_skills does not', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const claudeHome = path.join(home, '.claude');
  const plug = path.join(home, 'plug');
  put(path.join(home, '.codex', 'skills', 'cx', 'SKILL.md'), 'x');
  put(path.join(claudeHome, 'skills', 'mine', 'SKILL.md'), 'x');
  put(path.join(plug, 'skills', 'go', 'SKILL.md'), 'x');
  put(path.join(claudeHome, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'tool@shop': [{ installPath: plug }] } }));
  put(path.join(home, 'proj', '.claude', 'skills', 'local', 'SKILL.md'), 'x');
  const opts = { claudeHome, projectPath: path.join(home, 'proj') };
  assert.deepStrictEqual(listSkills({ ...opts, source: true }).map((s) => [s.name, s.source]), [['cx', 'Codex'], ['local', 'Project'], ['mine', 'Personal'], ['tool:go', 'tool']]);
  assert.ok(listSkills(opts).every((s) => !('source' in s)));
});
