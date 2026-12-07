'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { defaultFileDiff } = require('./jobs');

const PER_FILE = 16000;
const TOTAL = 48000;
// 3.1.7 (R5): Groq's per-minute token limit is below 48k characters (job a1433012, HTTP 413).
const GROQ_ATTACH_TOTAL = 16000;

/**
 * API workers (zai, groq) have no file access: on 29 Nov zai was sent "review the Freebuff edit"
 * with 550 input tokens and no code, thought for 14k tokens and then failed. A read job's files
 * are attached here: each file's diff against HEAD when it has one, else its text. Scope paths are
 * already project-relative and checked; directories are skipped. Capped per file and in total.
 */
async function attachFiles(cwd, files, { fileDiff = defaultFileDiff, total = TOTAL } = {}) {
  if (!cwd || !Array.isArray(files) || !files.length) return '';
  const root = path.resolve(cwd);
  const parts = [];
  let used = 0;
  for (const rel of files) {
    if (used >= total) { parts.push(`### ${rel}\n(not attached: the ${total}-character limit was reached)`); continue; }
    if (rel.endsWith('/')) { parts.push(`### ${rel}\n(a directory: name single files to attach them)`); continue; }
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) continue;
    let body = '';
    let kind = 'diff';
    try { body = await fileDiff(root, rel); } catch { body = ''; }
    if (!body) {
      kind = 'file';
      try { body = await fs.readFile(abs, 'utf8'); } catch { parts.push(`### ${rel}\n(not found)`); continue; }
    }
    const room = Math.min(PER_FILE, total - used);
    const cut = body.length > room ? `${body.slice(0, room)}\n… cut at ${room} characters` : body;
    used += cut.length;
    parts.push(`### ${rel} (${kind === 'diff' ? 'uncommitted changes against HEAD' : 'current file'})\n\`\`\`${kind === 'diff' ? 'diff' : ''}\n${cut}\n\`\`\``);
  }
  return parts.length ? `\n\nATTACHED FILES (read-only, from the project; you have no other file access):\n\n${parts.join('\n\n')}` : '';
}

module.exports = { attachFiles, GROQ_ATTACH_TOTAL };
