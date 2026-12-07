'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createHaTools } = require('../ha-tools-mcp');

const NOW = Date.now();
const state = {
  project: 'SampleProject',
  engine: { engine: 'claude', busy: false, jobs: 0 },
  jobs: Array.from({ length: 12 }, (_, i) => ({ id: `j${i}`, worker: i % 2 ? 'freebuff' : 'claude-sonnet', state: 'done', summary: `Result ${i}`, startedAt: NOW - 1e6, endedAt: NOW - (12 - i) * 60000 })),
  decisions: [{ id: 'D-7', question: 'Push the branch?' }],
  ha: 'connected',
};
function memStore(init = null) { let v = init; return { get: () => v, set: (x) => { v = x; } }; }

async function mk(extra = {}) {
  const store = memStore();
  const srv = createHaTools({ port: 0, host: '127.0.0.1', store, getState: () => state, allow: async () => true, ...extra });
  const i = await srv.setEnabled(true);
  return { srv, store, url: i.url };
}

async function client(url) {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  return c;
}

test('Home Assistant sees three read-only Cortex tools and gets plain-text status', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  assert.match(s.url, /^http:\/\/[^/]+:\d+\/mcp\/[A-Za-z0-9_-]{20,}$/);
  const c = await client(s.url);
  t.after(() => c.close());
  const { tools } = await c.listTools();
  assert.deepStrictEqual(tools.map((x) => x.name).sort(), ['cortex_jobs', 'cortex_status', 'news_headlines']);
  assert.ok(tools.every((x) => x.annotations && x.annotations.readOnlyHint === true));
  const st = await c.callTool({ name: 'cortex_status', arguments: {} });
  assert.match(st.content[0].text, /Project: SampleProject/);
  assert.match(st.content[0].text, /D-7: Push the branch\?/);
  const jobs = await c.callTool({ name: 'cortex_jobs', arguments: { limit: 10 } });
  const lines = jobs.content[0].text.split('\n').filter((l) => l.startsWith('- '));
  assert.strictEqual(lines.length, 10);
  assert.match(lines[0], /Result 11/, 'newest first');
});

test('the URL secret is required, survives a restart, and only the allowed machine gets in', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const bad = s.url.replace(/\/mcp\/.+$/, '/mcp/wrongsecretwrongsecret00');
  assert.strictEqual((await fetch(bad, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
  const secret = s.store.get().secret;
  await s.srv.setEnabled(false);
  const again = await s.srv.setEnabled(true);
  assert.strictEqual(s.store.get().secret, secret);
  assert.ok(again.url.endsWith(secret));
  const shut = await mk({ allow: async () => false });
  t.after(() => shut.srv.stop());
  assert.strictEqual((await fetch(shut.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
});

test('a new secret locks out the old URL', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const old = s.url;
  const next = s.srv.newSecret();
  assert.notStrictEqual(next.url, old);
  assert.strictEqual((await fetch(old, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
});

test('news_headlines reads RSS titles (plain or CDATA), skips the feed title, caches, and reports a dead feed', async (t) => {
  const rss = `<?xml version="1.0"?><rss><channel><title>Top Stories</title><item><title><![CDATA[Rates held at 3.6%]]></title></item><item><title>Storm warning &amp; floods for SE Qld</title></item></channel></rss>`;
  let calls = 0;
  const fetchImpl = async (u) => { calls++; if (String(u).includes('dead')) throw new Error('ENOTFOUND'); return { ok: true, text: async () => rss }; };
  const s = await mk({ fetch: fetchImpl });
  t.after(() => s.srv.stop());
  const c = await client(s.url);
  t.after(() => c.close());
  const { tools } = await c.listTools();
  assert.ok(tools.some((x) => x.name === 'news_headlines'));
  const r = await c.callTool({ name: 'news_headlines', arguments: {} });
  assert.match(r.content[0].text, /Top Stories:\n- Rates held at 3\.6%\n- Storm warning & floods for SE Qld/);
  await c.callTool({ name: 'news_headlines', arguments: {} });
  assert.strictEqual(calls, 1, 'cached');
  s.store.set({ ...s.store.get(), feeds: ['https://dead.example/rss'] });
  const d = await c.callTool({ name: 'news_headlines', arguments: {} });
  assert.match(d.content[0].text, /could not be read/);
});

test('an error after start is reported and the server shows stopped', async (t) => {
  const logged = [];
  const s = await mk({ log: (m) => logged.push(m) });
  t.after(() => s.srv.stop());
  const raw = s.srv._server();
  t.after(() => raw.close());
  raw.emit('error', new Error('boom'));
  const i = s.srv.info();
  assert.strictEqual(i.running, false);
  assert.match(i.error, /boom/);
  assert.match(logged.join('\n'), /boom/);
});
