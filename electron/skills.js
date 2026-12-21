'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { frontMatter } = require('./collectors/inventory');

// Skills reach every worker, not only Claude ones (1 Dec: Freebuff, Copilot, Z.AI, Groq and
// Antigravity never saw one). delegate({ skill }) puts the SKILL.md body into the job's task.
const NAME_RE = /^[A-Za-z0-9_-]{1,64}(?::[A-Za-z0-9_-]{1,64})?$/;
const MAX_BODY = 15000;

const dirsOf = (d) => { try { return fs.readdirSync(d).filter((n) => !n.startsWith('.')); } catch { return []; } };

// Skills other tools install (the shared ~/.agents folder, Codex, Copilot). Read first, so a Claude
// skill of the same name wins.
const OTHER_SKILL_DIRS = [['.agents', 'Shared'], ['.codex', 'Codex'], ['.copilot', 'Copilot']];

/** name -> { file, source }: other tools' skills, personal skills, installed plugins' skills (plugin:skill), then the project's own. */
function skillFiles({ projectPath = null, claudeHome = path.join(os.homedir(), '.claude') } = {}) {
  const out = new Map();
  const add = (name, file, source) => { if (NAME_RE.test(name) && fs.existsSync(file)) out.set(name, { file, source }); };
  for (const [d, source] of OTHER_SKILL_DIRS) {
    const root = path.join(path.dirname(claudeHome), d, 'skills');
    for (const n of dirsOf(root)) add(n, path.join(root, n, 'SKILL.md'), source);
  }
  for (const n of dirsOf(path.join(claudeHome, 'skills'))) add(n, path.join(claudeHome, 'skills', n, 'SKILL.md'), 'Personal');
  try {
    const j = JSON.parse(fs.readFileSync(path.join(claudeHome, 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const [key, v] of Object.entries((j && j.plugins) || {})) {
      const e = Array.isArray(v) ? v[0] : v;
      if (!e || typeof e.installPath !== 'string') continue;
      const plugin = key.split('@')[0];
      for (const n of dirsOf(path.join(e.installPath, 'skills'))) add(`${plugin}:${n}`, path.join(e.installPath, 'skills', n, 'SKILL.md'), plugin);
    }
  } catch { /* no plugins */ }
  if (projectPath) for (const n of dirsOf(path.join(projectPath, '.claude', 'skills'))) add(n, path.join(projectPath, '.claude', 'skills', n, 'SKILL.md'), 'Project');
  return out;
}

/** search: words, any of which may appear in a name or description (case ignored). source: true adds where each one comes from. */
function listSkills(opts = {}) {
  const words = typeof opts.search === 'string' ? opts.search.toLowerCase().split(/\s+/).filter(Boolean) : [];
  return [...skillFiles(opts)].map(([name, { file, source }]) => {
    const fm = frontMatter(file);
    return { name, ...(fm.description ? { description: String(fm.description).slice(0, 200) } : {}), ...(opts.source ? { source } : {}) };
  }).filter((s) => !words.length || words.some((w) => `${s.name} ${s.description || ''}`.toLowerCase().includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The SKILL.md body without its front matter, or null for an unknown name. */
function readSkill(name, opts) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return null;
  const hit = skillFiles(opts).get(name);
  if (!hit) return null;
  const { file } = hit;
  try {
    const body = fs.readFileSync(file, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    return body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}\n[skill text cut at ${MAX_BODY} characters]` : body;
  } catch { return null; }
}

/** The task a worker receives when Cortex passes a skill. */
const withSkill = (name, body, task) => `Follow this skill (${name}) while you do the task below. Files it mentions relative to itself are not available to you.\n<skill name="${name}">\n${body}\n</skill>\n\n${task}`;

module.exports = { listSkills, readSkill, withSkill };
