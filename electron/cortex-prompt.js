'use strict';
const fs = require('node:fs');
const path = require('node:path');

const PROMPT_FILE = path.join('.cortex', 'CORTEX.md');
const READY_MESSAGE = "You are Cortex. Read .cortex/CORTEX.md now and follow it exactly. Reply 'Cortex ready' when done.";

function atomicWrite(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw e;
  }
}

function ensureIgnored(projectPath) {
  const file = path.join(projectPath, '.gitignore');
  const line = '.cortex/CORTEX.md';
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const lines = text.split(/\r?\n/);
  if (lines.some((l) => l.trim() === line || l.trim() === '/.cortex/CORTEX.md' || l.trim() === '.cortex/' || l.trim() === '.cortex')) return;
  const next = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  atomicWrite(file, next);
}

/** Write the full Cortex prompt atomically and make sure git ignores it. */
function writeCortexPrompt(projectPath, content) {
  if (!projectPath) throw new Error('no project loaded');
  if (typeof content !== 'string' || !content.trim()) throw new Error('Cortex prompt is empty');
  const file = path.join(projectPath, PROMPT_FILE);
  atomicWrite(file, `${content.replace(/\s+$/, '')}\n`);
  ensureIgnored(projectPath);
  return file;
}

const COPILOT_FILE = path.join('.github', 'copilot-instructions.md');
const COPILOT_MARKER = '<!-- cortex:instructions -->';

/** Copilot auto-loads .github/copilot-instructions.md; keep a small, idempotent pointer there. */
function writeCopilotPointer(projectPath) {
  if (!projectPath) return null;
  const file = path.join(projectPath, COPILOT_FILE);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const block = `${COPILOT_MARKER}\n${READY_MESSAGE}\n`;
  const next = text.includes(COPILOT_MARKER)
    ? text.replace(new RegExp(`${COPILOT_MARKER}[\\s\\S]*?(?=\\n<!-- cortex:end -->|$)`, 'g'), block.trimEnd())
    : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${block}`;
  if (next !== text) atomicWrite(file, next);
  return file;
}

module.exports = { PROMPT_FILE, COPILOT_FILE, READY_MESSAGE, writeCortexPrompt, writeCopilotPointer, atomicWrite };