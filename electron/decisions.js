'use strict';
const fsDefault = require('node:fs');
const path = require('node:path');
const { writeJson, readJsonKeep } = require('./json-file');

// Questions Cortex needs Alex to answer, kept apart from tasks so they are
// easy to see and answer in one click. Stored per project in
// .cortex/decisions.json; numbered D-1, D-2 ... for that project.
const MAX_KEEP = 200;
// Standing rules: "Always allow this" stores tag -> option label in .cortex/decision-rules.json,
// and later decisions with that tag answer themselves. These tags always ask.
const NEVER_AUTO = new Set(['push', 'delete', 'outside-project', 'power', 'engine-switch']);
const TAG_RE = /^[a-z][a-z0-9-]{1,39}$/;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function createDecisionStore({ getProjectPath = () => null, fs = fsDefault, now = Date.now, onChange = null, onAnswer = null, log = console.warn } = {}) {
  const file = () => { const p = getProjectPath(); return p ? path.join(p, '.cortex', 'decisions.json') : null; };
  function load() {
    const f = file();
    if (!f) return { next: 1, items: [] };
    const raw = readJsonKeep(f, fs, log);
    if (raw && typeof raw === 'object') return { next: Number.isInteger(raw.next) && raw.next > 0 ? raw.next : 1, items: Array.isArray(raw.items) ? raw.items : [] };
    // A damaged file was kept aside: number new decisions above every id it holds,
    // so no new D-n reuses one Cortex already knows.
    if (raw === undefined && fs.existsSync(f)) return { next: nextAfterDamage(f), items: [] };
    return { next: 1, items: [] };
  }
  function nextAfterDamage(f) {
    try {
      let max = 0;
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bD-(\d+)\b/g)) max = Math.max(max, Number(m[1]));
      return max + 1;
    } catch { return Math.floor(now() / 1000); }
  }
  function save(state) {
    const f = file();
    if (!f) throw new Error('no project is loaded');
    // Keep every open decision; trim the oldest closed ones.
    const open = state.items.filter((d) => d.state === 'open');
    const closed = state.items.filter((d) => d.state !== 'open').slice(-Math.max(0, MAX_KEEP - open.length));
    const items = state.items.filter((d) => open.includes(d) || closed.includes(d));
    writeJson(f, { next: state.next, items }, fs, 2);
    if (onChange) onChange(list());
  }
  const rulesFile = () => { const p = getProjectPath(); return p ? path.join(p, '.cortex', 'decision-rules.json') : null; };
  function rules() {
    const f = rulesFile();
    if (!f) return [];
    const r = readJsonKeep(f, fs, log);
    return Array.isArray(r) ? r.filter((x) => x && TAG_RE.test(x.tag) && !NEVER_AUTO.has(x.tag)) : [];
  }
  function saveRules(list) {
    const f = rulesFile();
    if (!f) throw new Error('no project is loaded');
    writeJson(f, list, fs, 2);
  }
  function removeRule(tag) { saveRules(rules().filter((r) => r.tag !== tag)); return rules(); }

  function list() {
    const { items } = load();
    return { open: items.filter((d) => d.state === 'open'), recent: items.filter((d) => d.state !== 'open').slice(-20).reverse() };
  }

  // kind 'choice' needs 2 to 4 options; kind 'blocker' (raise a budget, reopen an editor) may have one ("Done, continue").
  // app: a small object for a card the app itself raised and acts on (never set from the MCP tool).
  function ask({ question, context = '', options = [], recommended = null, blocking = false, kind = 'choice', tag = null, app = null } = {}) {
    const q = str(question, 300);
    if (!q) throw new Error('question is required');
    const k = kind === 'blocker' ? 'blocker' : 'choice';
    const opts = (Array.isArray(options) ? options : []).map((o, i) => ({
      id: String(i + 1), label: str(o && o.label, 80), detail: str(o && o.detail, 300),
    })).filter((o) => o.label);
    if (k === 'blocker' ? (opts.length < 1 || opts.length > 4) : (opts.length < 2 || opts.length > 4)) throw new Error(k === 'blocker' ? 'give 1 to 4 options, each with a label' : 'give 2 to 4 options, each with a label');
    const rec = recommended === null || recommended === undefined ? null : opts.find((o) => o.id === String(recommended) || o.label === recommended);
    const state = load();
    const d = {
      id: `D-${state.next}`, question: q, context: str(context, 1200), options: opts,
      recommended: rec ? rec.id : null, blocking: !!blocking, kind: k, state: 'open', createdAt: now(),
      ...(typeof tag === 'string' && TAG_RE.test(tag) ? { tag } : {}),
      ...(app && typeof app === 'object' ? { app } : {}),
    };
    state.next += 1;
    // A standing rule for this tag answers at once; Cortex still gets the usual [decision] line.
    // Never for a blocker: it is a step only the user can take, and a rule cannot take it (D-94, D-96).
    const rule = d.tag && k !== 'blocker' && !NEVER_AUTO.has(d.tag) ? rules().find((r) => r.tag === d.tag) : null;
    const ruled = rule ? opts.find((o) => o.label === rule.option) : null;
    if (ruled) {
      d.state = 'answered';
      d.answer = { optionId: ruled.id, label: ruled.label, note: `Standing rule "${d.tag}"`, at: now(), auto: true };
    }
    state.items.push(d);
    save(state);
    if (ruled && onAnswer) onAnswer(d);
    return d;
  }

  function answer(id, { optionId, note = '', always = false } = {}) {
    const state = load();
    const d = state.items.find((x) => x.id === id);
    if (!d) throw new Error('unknown decision');
    if (d.state !== 'open') throw new Error(`decision ${id} is already ${d.state}`);
    const opt = d.options.find((o) => o.id === String(optionId));
    if (!opt) throw new Error('unknown option');
    d.state = 'answered';
    d.answer = { optionId: opt.id, label: opt.label, note: str(note, 600), at: now() };
    save(state);
    if (always && d.tag && d.kind !== 'blocker' && !NEVER_AUTO.has(d.tag)) saveRules([...rules().filter((r) => r.tag !== d.tag), { tag: d.tag, option: opt.label, createdAt: now() }]);
    if (onAnswer) onAnswer(d);
    return d;
  }

  function withdraw(id, reason = '') {
    const state = load();
    const d = state.items.find((x) => x.id === id);
    if (!d) throw new Error('unknown decision');
    if (d.state !== 'open') throw new Error(`decision ${id} is already ${d.state}`);
    d.state = 'withdrawn';
    d.withdrawn = { reason: str(reason, 300), at: now() };
    save(state);
    return d;
  }

  return { list, ask, answer, withdraw, rules, removeRule };
}

/** The line Cortex receives when Alex answers. */
function answerLine(d, userName = 'the user') {
  return `[decision] ${d.id} "${d.question.slice(0, 160)}": ${userName} chose "${d.answer.label}".${d.answer.note ? ` Note: ${d.answer.note}` : ''} Act on it now, and tick the .cortex/plan.md line it settles.`;
}

module.exports = { createDecisionStore, answerLine, NEVER_AUTO };
