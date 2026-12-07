'use strict';

const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;
const stripAnsi = (s) => String(s).replace(ANSI, '').replace(/\r/g, '');

const last = (re, text) => { let m = null; for (const x of text.matchAll(re)) m = x; return m; };
const r2 = (n) => Math.round(n * 100) / 100;

const AGY_GROUPS = [
  ['GEMINI MODELS', 'Antigravity · Gemini (weekly)'],
  ['CLAUDE AND GPT MODELS', 'Antigravity · Claude/GPT (weekly)'],
];

const GROUP_HEADERS = AGY_GROUPS.map(([h]) => h).join('|');

// Never reads or returns the "Account:" line. The gap after a header cannot cross into another group's header.
function parseAntigravityUsage(text, capturedAtMs) {
  const t = stripAnsi(text);
  const out = [];
  for (const [header, label] of AGY_GROUPS) {
    const re = new RegExp(`${header}(?:(?!${GROUP_HEADERS})[\\s\\S])*?Weekly Limit Remaining\\s*\\[[^\\]]*\\]\\s*([\\d.]+)%\\s*(?:Refreshes in\\s*((?:\\d+d)?\\s*(?:\\d+h)?\\s*(?:\\d+m)?))?`, 'g');
    const m = last(re, t);
    if (!m) continue;
    const parts = /^(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec((m[2] || '').trim());
    const mins = parts && (parts[1] || parts[2] || parts[3])
      ? Number(parts[1] || 0) * 1440 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0) : null;
    out.push({
      label, percentUsed: r2(100 - Number(m[1])),
      resetsAt: mins === null ? null : new Date(capturedAtMs + mins * 60000).toISOString(),
    });
  }
  return out.length ? out : null;
}

const MODEL_RE = /(?:DeepSeek V[\d.]+ \w+(?: Fast)?|MiMo v?[\d.]+ \w+(?: (?:Fast|Slow))?|GLM [\d.]+ \w+|GPT-[\d.]+ \w+|Solar (?:Mini|Pro) \d+|Muse Spark [\d.]+|Gemini [\d.]+ \w+)/g;

function parseFreebuffUsage(text) {
  const t = stripAnsi(text);
  const m = last(/(\d+)\s*\/\s*(\d+)\s*hours? remaining/gi, t);
  if (!m) return null;
  const a = Number(m[1]); const b = Number(m[2]);
  const w = { label: 'Freebuff · session hours', percentUsed: b > 0 ? ((b - a) / b) * 100 : null, used: b - a, limit: b, unit: 'h', resetsAt: null };
  const streak = last(/(\d+)\s*day streak/g, t);
  const model = last(MODEL_RE, t);
  const note = [streak && `${streak[1]} day streak`, model && model[0]].filter(Boolean).join(' · ');
  if (note) w.note = note;
  if (model) w.model = model[0];
  return [w];
}

// 3.1.7 (live review N1): the CLI footer reads "<model>[ • effort] · <path> · /model to change" and no longer
// prints plan hours, so the active model is read from that line alone (a model named in task text never counts).
function parseFreebuffModel(text) {
  let found = null;
  for (const line of stripAnsi(String(text || '')).split(/\r?\n/)) {
    if (!/\/model\s+to change/.test(line)) continue;
    const m = line.match(MODEL_RE);
    if (m) found = m[0];
  }
  return found;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "9:40pm" or "1pm" -> [hour24, minute] or null
function clock(s) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])m$/i.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]); const min = Number(m[2] || 0);
  if (h < 1 || h > 12 || min > 59) return null;
  return [(h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0), min];
}

// Next occurrence of the reset in the machine's local time zone; null when unparseable.
// ponytail: the "(tz)" in the text is not used; the PC and Claude share a zone.
function claudeResetAt(when, nowMs) {
  const now = new Date(nowMs);
  const tod = clock(when);
  if (tod) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), tod[0], tod[1]);
    if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  const m = /^([A-Za-z]{3})[a-z]*\.?\s*(\d{1,2}),?\s*(.+)$/.exec(when.trim());
  const c = m && clock(m[3]);
  const mon = m && MONTHS.indexOf(m[1].toLowerCase());
  if (!c || mon < 0) return null;
  const d = new Date(now.getFullYear(), mon, Number(m[2]), c[0], c[1]);
  if (d.getTime() < nowMs) d.setFullYear(d.getFullYear() + 1);
  return d.toISOString();
}

function parseClaudeUsage(text, capturedAtMs) {
  const t = stripAnsi(text);
  // Claude's TUI can concatenate the label and number ("Currentsession0%used").
  // A word boundary would reject that real live shape; the percent-in-block
  // check below is what prevents unrelated "Session cost" text from matching.
  const heads = [...t.matchAll(/Current\s*(session|week)(?:\s*(\([^)\n]*\)))?/g)];
  const byLabel = new Map();
  const at = new Map(); // label -> text index of the reading, so a later reading wins
  heads.forEach((h, i) => {
    const block = t.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : undefined);
    const pct = /(\d+(?:\.\d+)?)\s*%\s*used/.exec(block);
    if (!pct) return;
    const label = h[1] === 'session' ? 'Claude · session (5-hour)' : `Claude · week${h[2] ? ` ${h[2]}` : ''}`;
    const w = { label, percentUsed: Number(pct[1]), resetsAt: null };
    // the TUI often draws the next text right after "(tz)" with no newline
    const r = /(?:used\s*)?Resets\s*([^\n(]+?)\s*\(([^)\n]*)\)/.exec(block) || /(?:used\s*)?Resets\s*([^\n(]+?)\s*(?:\n|$)/.exec(block);
    if (r) {
      w.resetText = `Resets ${r[1].trim()}${r[2] ? ` (${r[2]})` : ''}`;
      w.resetsAt = claudeResetAt(r[1], capturedAtMs);
    }
    byLabel.set(label, w); // later (redrawn) block wins
    at.set(label, h.index);
  });
  // Claude Code's footer warning: "You've used 95% of your 5-hour limit · resets 9pm (Australia/Canberra)".
  // 13 Nov: the gauge read 71% (an older /usage panel) while this footer said 95%. The later text wins.
  for (const f of t.matchAll(/You['’]ve\s*used\s*(\d+(?:\.\d+)?)\s*%\s*of\s*your\s*(5-hour|weekly|week)\s*limit(?:\s*[·•-]\s*resets\s*([^\n(·•]+?)\s*(?:\(([^)\n]*)\))?)?(?=\s*[·•/\n]|$)/gi)) {
    const label = /5-hour/i.test(f[2]) ? 'Claude · session (5-hour)' : 'Claude · week (all models)';
    if ((at.get(label) ?? -1) > f.index) continue;
    const w = { label, percentUsed: Number(f[1]), resetsAt: null };
    if (f[3]) { w.resetText = `Resets ${f[3].trim()}${f[4] ? ` (${f[4]})` : ''}`; w.resetsAt = claudeResetAt(f[3], capturedAtMs); }
    byLabel.set(label, w);
    at.set(label, f.index);
  }
  return byLabel.size ? [...byLabel.values()] : null;
}

module.exports = { stripAnsi, parseAntigravityUsage, parseFreebuffUsage, parseFreebuffModel, parseClaudeUsage };
