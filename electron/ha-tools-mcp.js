'use strict';
const http = require('node:http');
const os = require('node:os');
const crypto = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const { digest } = require('./phone-assistant');
const { clean } = require('./wall-state');

// Cortex as tools for Home Assistant's AI (HA's "Model Context Protocol Client" integration).
// Read-only: status and recent jobs, nothing that changes anything. HA's MCP client logs in with
// OAuth or not at all, so access is: the Home Assistant machine only (allow(ip)) plus a secret path.
const DEFAULT_PORT = 5392;
const MAX_BODY = 65536;
const RUNNING = new Set(['queued', 'running']);
// Free public RSS, no account; override with "feeds": [...] in ha-tools.json. Fetched only when HA's AI asks.
const DEFAULT_FEEDS = ['https://www.abc.net.au/news/feed/45910/rss.xml']; // ABC News (Australia) top stories
const NEWS_TTL_MS = 15 * 60000;
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" };
const unxml = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(amp|lt|gt|quot|#39|apos);/g, (m) => ENTITIES[m]).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** Feed title plus up to `max` item titles from RSS or Atom text. */
function headlines(xml, max = 8) {
  const titles = [...String(xml).matchAll(/<title[^>]*>([\s\S]*?)<\/title>/g)].map((m) => unxml(m[1])).filter(Boolean);
  const [feed, ...items] = titles;
  return { feed: feed || 'News', items: [...new Set(items.filter((x) => x !== feed))].slice(0, max) };
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });
const mins = (ms) => Math.max(0, Math.round(ms / 60000));

/** getState() -> same input as phone-assistant digest(); store: { get(), set() } holds { enabled, secret }. */
function createHaTools({ store, getState, allow, port = DEFAULT_PORT, host = '0.0.0.0', now = Date.now, fetch = globalThis.fetch, log = (m) => console.warn(m) }) {
  let server = null;
  let news = { key: '', at: 0, text: '' };
  let boundPort = null;
  let lastError = null;
  const cfg = () => store.get() || {};
  const secret = () => {
    if (!cfg().secret) store.set({ ...cfg(), secret: crypto.randomBytes(24).toString('base64url') });
    return cfg().secret;
  };
  const url = () => `http://${host === '0.0.0.0' ? lanAddress() : host}:${boundPort || port}/mcp/${secret()}`;

  function build() {
    const s = new McpServer({ name: 'cortex', version: '1.0.0' });
    const ro = { readOnlyHint: true, openWorldHint: false };
    s.registerTool('cortex_status', {
      description: 'What Cortex (the AI coding team on the PC) is doing now: running jobs, recent results, questions waiting for the user, Autopilot, PC load (CPU, RAM, GPU, disk) and Home Assistant link. Plain text.',
      inputSchema: {}, annotations: ro,
    }, async () => text(digest(getState(), { now: now() })));
    s.registerTool('cortex_jobs', {
      description: 'Finished Cortex jobs, newest first: worker (claude-sonnet, freebuff, copilot...), result and how long ago. Use for "what did Claude or Freebuff do".',
      inputSchema: { limit: z.number().int().min(1).max(20).optional().describe('how many jobs, default 8') }, annotations: ro,
    }, async ({ limit = 8 }) => {
      const st = getState() || {};
      const jobs = (Array.isArray(st.jobs) ? st.jobs : []).filter((j) => j && j.worker && !RUNNING.has(j.state))
        .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)).slice(0, limit);
      if (!jobs.length) return text('No finished jobs this session.');
      return text(['Finished jobs, newest first:', ...jobs.map((j) => `- ${j.worker} ${j.state} ${mins(now() - (j.endedAt || now()))} min ago: ${clean(String(j.summary || j.error || j.task || '').replace(/\s+/g, ' '), 240)}`)].join('\n'));
    });
    s.registerTool('news_headlines', {
      description: 'Current news headlines from the user\'s news feeds (ABC News Australia by default). Use for a morning briefing or "what is in the news".',
      inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: true },
    }, async () => text(await readNews()));
    return s;
  }

  async function readNews() {
    const feeds = (Array.isArray(cfg().feeds) ? cfg().feeds : DEFAULT_FEEDS).filter((u) => /^https?:\/\//.test(String(u))).slice(0, 4);
    const key = feeds.join(' ');
    if (news.key === key && now() - news.at < NEWS_TTL_MS) return news.text;
    const parts = await Promise.all(feeds.map(async (u) => {
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'CortexOverlay/1 (RSS)' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const h = headlines(await r.text());
        return h.items.length ? `${h.feed}:\n${h.items.map((x) => `- ${x}`).join('\n')}` : `${h.feed}: no headlines.`;
      } catch { return `A news feed could not be read (${new URL(u).hostname}).`; }
    }));
    const out = parts.join('\n\n') || 'No news feeds are set.';
    if (!/could not be read/.test(out)) news = { key, at: now(), text: out };
    return out;
  }

  const send = (res, status, msg) => { if (!res.headersSent) { res.writeHead(status, { 'content-type': 'text/plain' }); res.end(msg); } };

  async function handle(req, res) {
    if (!(await Promise.resolve(allow(req.socket.remoteAddress)).catch(() => false))) return send(res, 403, 'forbidden');
    const want = Buffer.from(`/mcp/${secret()}`);
    const got = Buffer.from(new URL(req.url, 'http://x').pathname);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(res, 404, 'not found');
    if (req.method !== 'POST') return send(res, 405, 'method not allowed'); // stateless: no SSE stream to open
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) return send(res, 413, 'too large'); chunks.push(c); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, 'bad json'); }
    const mcp = build();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close().catch(() => {}); mcp.close().catch(() => {}); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
    return undefined;
  }

  const api = {
    start() {
      if (server) return Promise.resolve(boundPort);
      return new Promise((resolve, reject) => {
        const s = http.createServer((req, res) => { handle(req, res).catch(() => send(res, 500, 'internal error')); });
        s.once('error', reject);
        s.listen(port, host, () => {
          // 3.1.6: an error after a good listen used to hit the settled promise and was lost.
          s.off('error', reject);
          s.on('error', (e) => { lastError = `Stopped: ${e && e.message}`; log(`ha tools server: ${e && e.message}`); server = null; boundPort = null; });
          server = s; boundPort = s.address().port; resolve(boundPort);
        });
      });
    },
    stop() {
      if (!server) return Promise.resolve();
      const s = server; server = null; boundPort = null;
      return new Promise((r) => s.close(() => r()));
    },
    _server: () => server, // test hook
    info: () => ({ enabled: !!cfg().enabled, running: !!server, url: server ? url() : null, ...(lastError ? { error: lastError } : {}) }),
    async setEnabled(on) {
      store.set({ ...cfg(), enabled: on === true });
      lastError = null;
      if (on === true) {
        try { await api.start(); } catch (e) { lastError = e && e.code === 'EADDRINUSE' ? `Port ${port} is in use by another program.` : `Could not start: ${e && e.message}`; }
      } else await api.stop();
      return api.info();
    },
    /** Replaces the URL secret: the old URL stops working. */
    newSecret() { store.set({ ...cfg(), secret: crypto.randomBytes(24).toString('base64url') }); return api.info(); },
  };
  return api;
}

module.exports = { createHaTools, DEFAULT_PORT, lanAddress, headlines };
