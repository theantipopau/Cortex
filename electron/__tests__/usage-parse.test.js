'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stripAnsi, parseAntigravityUsage, parseFreebuffUsage } = require('../usage-parse');

const T0 = Date.parse('2026-11-01T12:00:00.000Z');
const E = '\x1b';
const AGY = [
  `${E}[1m└ Models & Quota${E}[0m`,
  `  Account: alex@example.com`,
  `${E}[36mGEMINI MODELS${E}[0m`,
  `  Models within this group: Gemini Flash, Gemini Pro  Weekly Limit Remaining${E}[32m[████████]${E}[0m 98.08%Refreshes in 163h 20m`,
  `${E}[36mCLAUDE AND GPT MODELS${E}[0m`,
  `  Models within this group: Claude Opus, Claude Sonnet, GPT-OSS  Weekly Limit Remaining[████████] 100.00%Quota available`,
].join('\r\n');
const FB = `${E}[1mSession active${E}[0m\r\n12/53 hours remaining\r\n39 day streak\r\n${E}[2mDeepSeek V4.1 Flash${E}[0m`;

test('stripAnsi removes CSI and OSC', () => {
  assert.strictEqual(stripAnsi(`${E}[1;32mhi${E}[0m${E}]0;title\x07 there`), 'hi there');
});

test('antigravity: two groups, percent, reset, no email', () => {
  const w = parseAntigravityUsage(AGY, T0);
  assert.strictEqual(w.length, 2);
  assert.deepStrictEqual(w[0], {
    label: 'Antigravity · Gemini (weekly)', percentUsed: 1.92,
    resetsAt: new Date(T0 + (163 * 60 + 20) * 60000).toISOString(),
  });
  assert.deepStrictEqual(w[1], { label: 'Antigravity · Claude/GPT (weekly)', percentUsed: 0, resetsAt: null });
  assert.ok(!JSON.stringify(w).includes('alex@example.com'));
});

test('antigravity: null when no usage text; works from split chunks joined', () => {
  assert.strictEqual(parseAntigravityUsage('hello world', T0), null);
  const w = parseAntigravityUsage(AGY.slice(0, 120) + AGY.slice(120), T0);
  assert.strictEqual(w.length, 2);
  assert.strictEqual(parseAntigravityUsage(AGY.slice(0, 120), T0), null);
});

test('freebuff: hours remaining, streak, model', () => {
  const w = parseFreebuffUsage(FB, T0);
  assert.deepStrictEqual(w, [{
    label: 'Freebuff · session hours', percentUsed: (41 / 53) * 100, used: 41, limit: 53, unit: 'h',
    resetsAt: null, note: '39 day streak · DeepSeek V4.1 Flash', model: 'DeepSeek V4.1 Flash',
  }]);
});

test('freebuff: footer model names', () => {
  for (const m of ['MiMo v2.6 Flash Fast', 'MiMo 2.6 Pro', 'GLM 5.3 Flash', 'DeepSeek V4.1 Flash Fast', 'GPT-6 Luna', 'Solar Mini 4', 'Solar Pro 4', 'Muse Spark 1.3', 'Gemini 3.8 Flash', 'Gemini 4 Argon', 'GPT-6.1 Terra']) {
    assert.strictEqual(parseFreebuffUsage(`12/53 hours remaining
${m}`, T0)[0].model, m);
  }
});

test('freebuff: last match wins, null when absent', () => {
  assert.strictEqual(parseFreebuffUsage('nothing', T0), null);
  assert.strictEqual(parseFreebuffUsage('12/53 hours remaining ... 11/53 hours remaining', T0)[0].used, 42);
});

const agyWith = (reset) => `GEMINI MODELS\n  Weekly Limit Remaining[██] 90.00%${reset}\nCLAUDE AND GPT MODELS\n  Weekly Limit Remaining[██] 100.00%Quota available`;
test('antigravity reset formats: d/h/m combos, single parts, unparseable', () => {
  const at = (r) => parseAntigravityUsage(agyWith(r), T0)[0].resetsAt;
  assert.strictEqual(at('Refreshes in 3d 4h'), new Date(T0 + (3 * 1440 + 240) * 60000).toISOString());
  assert.strictEqual(at('Refreshes in 45m'), new Date(T0 + 45 * 60000).toISOString());
  assert.strictEqual(at('Refreshes in 1h'), new Date(T0 + 3600000).toISOString());
  assert.strictEqual(at('Refreshes in soon'), null);
  assert.strictEqual(parseAntigravityUsage(agyWith('Refreshes in soon'), T0).length, 2);
});

test('antigravity: truncated Gemini line does not borrow the Claude/GPT numbers', () => {
  const w = parseAntigravityUsage('GEMINI MODELS\n  Models within this group: Gemini Flash\nCLAUDE AND GPT MODELS\n  Weekly Limit Remaining[██] 80.00%Quota available', T0);
  assert.deepStrictEqual(w.map((x) => x.label), ['Antigravity · Claude/GPT (weekly)']);
  assert.strictEqual(w[0].percentUsed, 20);
});

const { parseClaudeUsage } = require('../usage-parse');
const fs = require('node:fs');
const path = require('node:path');
const CL = [
  `${E}[1mCurrent session${E}[0m`,
  `${E}[32m[██████████░░░░░]${E}[0m 65% used`,
  'Resets 9:40pm (Australia/Canberra)',
  '',
  'Current week (all models)',
  '[██████████░░░░░] 65% used',
  'Resets Nov 7, 1pm (Australia/Canberra)',
  'Session cost: $1.20  tokens 12,345',
].join('\r\n');

test('claude: session + week, time-of-day reset later today / earlier => tomorrow, date reset', () => {
  const local = (...a) => new Date(...a).toISOString();
  const early = new Date(2026, 10, 1, 8, 0).getTime();
  let w = parseClaudeUsage(CL, early);
  assert.deepStrictEqual(w.map((x) => x.label), ['Claude · session (5-hour)', 'Claude · week (all models)']);
  assert.strictEqual(w[0].percentUsed, 65);
  assert.strictEqual(w[0].resetsAt, local(2026, 10, 1, 21, 40));
  assert.strictEqual(w[0].resetText, 'Resets 9:40pm (Australia/Canberra)');
  assert.strictEqual(w[1].resetsAt, local(2026, 10, 7, 13, 0));
  w = parseClaudeUsage(CL, new Date(2026, 10, 1, 22, 0).getTime());
  assert.strictEqual(w[0].resetsAt, local(2026, 10, 2, 21, 40));
});

const CL_COMPACT = [
  'Currentsession',
  '████████████████100%usedResets4:10pm(Australia/Canberra)',
  'Currentweek(allmodels)',
  '████████████████99%usedResetsNov7,1pm(Australia/Canberra)',
].join('');

test('claude: compact TUI without spaces still parses both windows', () => {
  const now = new Date(2026, 10, 2, 14, 38).getTime();
  const w = parseClaudeUsage(CL_COMPACT, now);
  assert.strictEqual(w.length, 2);
  assert.strictEqual(w[0].percentUsed, 100);
  assert.strictEqual(w[1].percentUsed, 99);
  assert.strictEqual(w[0].resetText, 'Resets 4:10pm (Australia/Canberra)');
  assert.strictEqual(w[0].resetsAt, new Date(2026, 10, 2, 16, 10).toISOString());
  assert.strictEqual(w[1].resetsAt, new Date(2026, 10, 7, 13, 0).toISOString());
});

test('claude: unparseable reset keeps resetText with null resetsAt; no usage text => null; cost ignored', () => {
  const w = parseClaudeUsage('Current session\n[██] 10% used\nResets whenever (UTC)\n', T0);
  assert.strictEqual(w[0].resetsAt, null);
  assert.strictEqual(w[0].resetText, 'Resets whenever (UTC)');
  assert.strictEqual(parseClaudeUsage('Session cost $3', T0), null);
  assert.strictEqual(parseClaudeUsage(CL, T0).length, 2);
});

test('claude: scrubbed live /usage capture parses both windows through the existing parser', () => {
  const capture = fs.readFileSync(path.join(__dirname, 'fixtures', 'usage', 'claude-usage-scrubbed.txt'), 'utf8');
  const now = new Date(2026, 10, 3, 14, 0).getTime();
  const w = parseClaudeUsage(capture, now);
  assert.deepStrictEqual(w.map((x) => x.label), ['Claude · session (5-hour)', 'Claude · week (all models)']);
  assert.strictEqual(w[0].percentUsed, 65);
  assert.strictEqual(w[1].percentUsed, 45);
  assert.strictEqual(w[0].resetText, 'Resets 9:40pm (Australia/Canberra)');
  assert.ok(!capture.includes('alex@'));
});

test('claude: scrubbed live concatenated capture parses both windows with no separator', () => {
  const capture = 'Total~57tok/turnCurrentsession0%usedResets10pm(Australia/Canberra)Currentweek(allmodels)' +
    '████████████████100%usedResetsNov7,1pm(Australia/Canberra)Usage credits are off';
  const now = new Date(2026, 10, 3, 14, 0).getTime();
  const w = parseClaudeUsage(capture, now);
  assert.deepStrictEqual(w.map((x) => x.label), ['Claude · session (5-hour)', 'Claude · week (allmodels)']);
  assert.strictEqual(w[0].percentUsed, 0);
  assert.strictEqual(w[1].percentUsed, 100);
  assert.strictEqual(w[0].resetText, 'Resets 10pm (Australia/Canberra)');
});

test("claude: the footer warning updates the 5-hour reading when it is newer than the /usage panel", () => {
  const { parseClaudeUsage } = require('../usage-parse');
  const T = Date.UTC(2026, 10, 13, 9, 0);
  const w = parseClaudeUsage("Current session\n  71% used\n  Resets 9pm (Australia/Canberra)\nlater\nYou\u2019ve used 95% of your 5-hour limit · resets 9pm (Australia/Canberra) · /upgrade", T);
  // 19 Dec: resets are read in the machine's zone (see claudeResetAt), so expect the next local 9pm.
  const next9 = new Date(2026, 10, 13, 21, 0); if (next9.getTime() <= T) next9.setDate(next9.getDate() + 1);
  assert.deepStrictEqual(w.map((x) => [x.label, x.percentUsed, x.resetsAt]), [['Claude · session (5-hour)', 95, next9.toISOString()]]);
  const older = parseClaudeUsage("You've used 95% of your 5-hour limit · resets 9pm (UTC)\nCurrent session\n  3% used", T);
  assert.strictEqual(older[0].percentUsed, 3, 'a newer /usage panel wins over an older footer');
});

// 3.1.7 (6 Dec live review N1): the footer has no "hours remaining" any more, so the active model was
// never read (null in all 80 Freebuff jobs). Read it from the footer itself.
test('parseFreebuffModel reads the model from the CLI footer, not from task text', () => {
  const { parseFreebuffModel } = require('../usage-parse');
  const footer = '\x1b[38;2;158;252;98mDeepSeek V4.1 Flash Fast • max \x1b[38;2;172;179;191m· C:/x/Example ·\x1b[38;2;158;252;98m/model \x1b[38;2;172;179;191mto change · Chat: New chat';
  assert.strictEqual(parseFreebuffModel(`TASK: retry on MiMo 2.6 Pro\n${footer}`), 'DeepSeek V4.1 Flash Fast');
  assert.strictEqual(parseFreebuffModel('MiMo 2.6 Pro · E:\Game · /model to change · Chat: x'), 'MiMo 2.6 Pro');
  assert.strictEqual(parseFreebuffModel('TASK: use MiMo 2.6 Pro'), null);
});
