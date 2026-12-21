#!/usr/bin/env node
/**
 * Real BrowserWindow render audit for the deterministic dashboard fixtures.
 * Captures geometry, overlap, clipping, minimum text and core-distance checks,
 * writes JSON plus annotated PNGs, and exits non-zero on any failure.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { compareToBaseline } from './audit-baseline.mjs';

// Measure in CSS pixels that match the target size on any monitor: a small or scaled display
// otherwise clamps hidden windows to the screen and the wide states render the narrow layout.
app.commandLine.appendSwitch('force-device-scale-factor', '1');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const overlay = path.resolve(__dirname, '..');
const client = path.join(overlay, 'client');
const outDir = path.join(overlay, '..', 'docs', 'audit');
// RENDER_AUDIT_SHARD=1/3 audits a third of the states, so three runs (own port each) can go side by side.
const [SHARD, SHARDS] = (process.env.RENDER_AUDIT_SHARD || '1/1').split('/').map(Number);
const reportPath = path.join(outDir, SHARDS > 1 ? `render-audit.${SHARD}.json` : 'render-audit.json');
const PORT = Number(process.env.RENDER_AUDIT_PORT) || 5199; // override when a dev server already holds 5199
const URL = `http://127.0.0.1:${PORT}/screenshot.html`;
const STATES = ['idle', 'two-jobs', 'exhausted', 'freebuff', 'blender', 'reduced', 'reports', 'settings', 'tasks', 'tasks-review', 'tasks-jobs', 'attention-one', 'attention-many', 'attention-long', 'attention-truth'].filter((_, i) => i % SHARDS === SHARD - 1);
const SIZES = [[1166, 1291], [1366, 768], [1920, 1080], [2560, 1392]];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let vite = null;

async function waitForServer(url) {
  for (let i = 0; i < 120; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* not ready */ }
    await wait(250);
  }
  throw new Error(`Vite did not start at ${url}`);
}

// 19 Dec: writes to docs/audit failed now and then with UNKNOWN on open, a different file each run
// (another process briefly holding it). Retry a few times before giving up.
async function writePng(file, data) {
  for (let i = 0; ; i++) {
    try { await fs.writeFile(file, data); return; } catch (e) { if (i >= 4) throw e; await wait(300); }
  }
}

async function stopVite() {
  if (!vite) return;
  try { vite.kill(); } catch { /* best effort */ }
  vite = null;
}

const READY_PROBE = `(() => {
  const root = document.getElementById('root');
  return {
    mounted: !!root && !!root.firstElementChild,
    settings: !!document.querySelector('.settings-dialog'),
    bar: !!document.querySelector('.dash-statusbar-main'),
    items: document.querySelectorAll('.dash-statusbar-item').length,
    fonts: document.fonts ? document.fonts.status : 'loaded',
  };
})()`;

/**
 * Wait until React has actually painted the fixture, not merely until the HTML
 * and its module graph have loaded. A cold Vite server can take seconds to
 * transform modules, so loadURL resolving is not proof of a render.
 * The settings fixture renders only the dialog, with no dashboard chrome.
 */
async function waitForRendered(win, label, timeoutMs = 30000) {
  const settingsState = label === 'settings';
  const deadline = Date.now() + timeoutMs;
  let lastProbe = null;
  while (Date.now() < deadline) {
    let probe = null;
    try { probe = await win.webContents.executeJavaScript(READY_PROBE); } catch (e) { probe = null; lastProbe = String(e && e.message); }
    if (probe) lastProbe = probe;
    if (probe && probe.mounted && probe.fonts === 'loaded'
      && (settingsState ? probe.settings : probe.bar && probe.items > 0)) {
      await win.webContents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      return;
    }
    await wait(100);
  }
  throw new Error(`Fixture did not render for ${label} within ${timeoutMs}ms (last probe: ${JSON.stringify(lastProbe)})`);
}

/**
 * Load the fixture once before auditing so Vite finishes its one-time dependency
 * optimisation and module transform. Vite may still force a full reload when it
 * discovers a dependency, so readiness is required again after that settles.
 */
async function warmUp() {
  const win = new BrowserWindow({ width: 1366, height: 768, useContentSize: true, enableLargerThanScreen: true, show: false, frame: false, webPreferences: { backgroundThrottling: false } });
  win.setContentSize(1366, 768);
  try {
    await win.loadURL(`${URL}?state=idle&noanim=1`);
    await waitForRendered(win, 'warmup');
    await wait(750);
    await waitForRendered(win, 'warmup');
    console.log('Dev server warm: dashboard rendered before the first capture.');
  } finally { win.destroy(); }
}

async function auditPage(win, state, width, height) {
  return win.webContents.executeJavaScript(`(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const textOf = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 100);
    const visible = (el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const screenScale = (el) => {
      const svg = el.closest('svg');
      if (!svg) return 1;
      const m = el.getScreenCTM?.() || svg.getScreenCTM?.();
      return m ? Math.hypot(m.a, m.b) : 1;
    };
    const fontPx = (el) => parseFloat(getComputedStyle(el).fontSize) || 0;
    const fontClass = (el) => {
      if (el.classList.contains('brain-compact-name')) return fontPx(el) * screenScale(el.closest('foreignObject') || el);
      return fontPx(el) * (el.namespaceURI === 'http://www.w3.org/2000/svg' ? screenScale(el) : 1);
    };
    let seq = 0;
    const elements = [];
    const add = (el, category, opts = {}) => {
      if (!el || !visible(el)) return;
      const id = opts.id || category + '-' + (++seq);
      el.dataset.auditId = id;
      const active = category === 'node-badge' && !!el.closest('.brain-node')?.classList.contains('is-active');
      const truncated = (['node-label', 'core-engine', 'core-model', 'task-title'].includes(category) || category.startsWith('runtime'))
        && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
      elements.push({ id, category, text: textOf(el), box: box(el), fontSize: fontClass(el), active, truncated, ...opts });
    };
    const selectors = [
      ['.brain-badge-bg', 'node-badge'],
      ['.brain-badge-status', 'status-badge'],
      ['.brain-badge-cortex', 'cortex-tag'],
      ['.brain-compact-name', 'node-label'],
      ['.brain-core-name', 'core-name'],
      ['.brain-core-engine', 'core-engine'],
      ['.brain-core-model', 'core-model'],
      ['.brain-core-pill', 'core-pill'],
      ['.brain-arm-label', 'arm-label'],
      ['.brain-core-state', 'core-state'],
      ['.brain-core-subagents', 'core-state'],
      ['.brain-ring-label', 'ring-label'],
      ['.brain-legend-btn', 'legend'],
      ['.brain-legend-popover', 'legend'],
      ['.brain-legend', 'legend'],
      ['.dash-nav-item', 'nav'],
      ['.dash-statusbar-item', 'runtime-bar-item'],
      ['.dash-statusbar-toggle', 'runtime-bar-toggle'],
      ['.runtime-drawer .dash-drawer-head h2', 'runtime-heading'],
      ['.runtime-drawer .dash-drawer-head p', 'runtime-note'],
      ['.runtime-section h3', 'runtime-heading'],
      ['.runtime-metric dt', 'runtime-label'],
      ['.runtime-metric dd', 'runtime-value-box'],
      ['.runtime-value', 'runtime-value'],
      ['.runtime-metric small', 'runtime-reason'],
      ['.runtime-history header span', 'runtime-label'],
      ['.runtime-history-grid span', 'runtime-label'],
      ['.runtime-history-grid strong', 'runtime-value'],
      ['.runtime-spark > span', 'runtime-note'],
      ['.dash-attention-btn', 'attention'],
      ['.dash-attention-header strong', 'attention'],
      ['.dash-attention-group h4', 'attention'],
      ['.dash-attention-title', 'attention'],
      ['.dash-attention-source', 'attention'],
      ['.dash-attention-detail', 'attention'],
      ['.dash-attention-hint', 'attention'],
      ['.dash-attention-age', 'attention'],
      ['.dash-attention-status', 'attention'],
      ['.dash-attention-action', 'attention'],
      ['.dash-attention-ack', 'attention'],
      ['.dash-attention-footer', 'attention'],
      ['.task-tabs button', 'task-tab'],
      ['.task-tabs-note', 'task-note'],
      ['.task-group > header .task-status', 'task-status'],
      ['.task-group > header > span:not(.task-status)', 'task-count'],
      ['.task-card-top strong', 'task-title'],
      ['.task-card-meta', 'task-meta'],
      ['.task-card-action', 'task-action'],
      ['.task-warning-chip', 'task-warning'],
      ['.task-warning-sev', 'task-warning'],
      ['.task-warning strong', 'task-warning'],
      ['.task-warning p', 'task-warning'],
      ['.task-detail-head h3', 'task-title'],
      ['.task-detail-reason', 'task-detail'],
      ['.task-fact dt', 'task-label'],
      ['.task-fact dd', 'task-detail'],
      ['.task-note', 'task-note'],
      ['.task-muted', 'task-note'],
      ['.task-body-text', 'task-detail'],
      ['.task-section h5', 'task-label'],
      ['.task-back', 'task-link'],
      ['.task-primary', 'task-button'],
      ['.task-secondary', 'task-button'],
      ['.task-link', 'task-link'],
      ['.task-attempt-head strong', 'task-detail'],
      ['.task-attempt-meta', 'task-meta'],
      ['.task-attempt p', 'task-detail'],
      ['.task-footer-note', 'task-note'],
    ];
    for (const [selector, category] of selectors) {
      document.querySelectorAll(selector).forEach((el) => add(el, category));
    }
    // Text that sits inside a chip/reason card is measured for font size only.
    const textOnly = [];
    document.querySelectorAll('.dash-nav-item span, .dash-legend, .brain-legend span').forEach((el) => {
      if (!visible(el)) return;
      textOnly.push({ text: textOf(el), fontSize: fontClass(el), category: 'text' });
    });
    const clips = [];
    const containers = ['.dash-sidebar', '.dash-centre', '.dash-centre-body', '.brain-view', '.brain-canvas-wrap', '.dash-console-shell', '.dash-bottom', '.dash-body', '.dash-statusbar', '.runtime-drawer', '.runtime-grid', '.runtime-section', '.runtime-history-grid', '.dash-attention-pop', '.dash-attention-dialog', '.dash-attention-item', '.dash-attention-group'];
    for (const selector of containers) {
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el)) continue;
        const style = getComputedStyle(el);
        const reachable = /(auto|scroll)/.test(style.overflowY) || /(auto|scroll)/.test(style.overflow);
        if (!reachable && el.scrollHeight > el.clientHeight + 1) clips.push({ selector, kind: 'scroll-height', clientHeight: el.clientHeight, scrollHeight: el.scrollHeight });
        if (!reachable && el.scrollWidth > el.clientWidth + 1) clips.push({ selector, kind: 'scroll-width', clientWidth: el.clientWidth, scrollWidth: el.scrollWidth });
      }
    }
    const topRow = document.querySelector('.dash-top')?.getBoundingClientRect() || null;
    if (topRow) for (const el of document.querySelectorAll('.dash-top > *')) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > topRow.bottom + 1 || r.top < topRow.top - 1) clips.push({ selector: '.dash-top > ' + (el.className || el.tagName), kind: 'top-row-overflow', bottom: r.bottom, rowBottom: topRow.bottom });
    }
    const canvas = document.querySelector('.brain-canvas-wrap')?.getBoundingClientRect() || null;
    const sidebar = document.querySelector('.dash-sidebar')?.getBoundingClientRect() || null;
    const core = document.querySelector('.brain-core-ring')?.getBoundingClientRect() || null;
    for (const item of elements) {
      const brainView = document.querySelector('.brain-view')?.getBoundingClientRect() || null;
      const related = item.category === 'nav' ? sidebar : item.category === 'legend' || item.category === 'reason-banner' ? brainView : item.category.startsWith('node') || item.category.startsWith('status') || item.category.startsWith('core') || item.category === 'cortex-tag' || item.category === 'arm-chip' || item.category === 'ring-label' || item.category === 'reason-card' ? canvas : null;
      if (!related) continue;
      if (item.box.left < related.left - 1 || item.box.right > related.right + 1 || item.box.top < related.top - 1 || item.box.bottom > related.bottom + 1) {
        clips.push({ selector: '.' + item.category, id: item.id, kind: 'outside-container' });
      }
    }
    const overlaps = [];
    for (let i = 0; i < elements.length; i++) {
      for (let j = i + 1; j < elements.length; j++) {
        const a = elements[i], b = elements[j];
        // The badge is a circle but getBoundingClientRect is square. A chip at
        // 45° outside the circle can intersect that square's corner while the
        // real shapes have a 2 px gap; brainParts checks that gap directly.
        const roundedPart = a.category === 'status-badge' || a.category === 'cortex-tag';
        const otherPart = b.category === 'status-badge' || b.category === 'cortex-tag';
        if ((roundedPart && b.category === 'node-badge') || (otherPart && a.category === 'node-badge')) continue;
        // The popover deliberately overlays the header/brain; its own scroll area
        // clips rows, so cross-surface and scrolled-row box overlaps are expected.
        if (a.category === 'attention' || b.category === 'attention') continue;
        // The task drawer is a modal surface over the Brain. Cross-surface overlap is
        // expected; overlaps between two task elements are still reported below.
        if (a.category.startsWith('task-') !== b.category.startsWith('task-')) continue;
        const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (w > 1 && h > 1) overlaps.push({ a: a.id, b: b.id, aCategory: a.category, bCategory: b.category, width: w, height: h, area: w * h });
      }
    }
    // Badge groups own a <title>, not rendered text. Only actual text nodes are
    // subject to the 11 px floor.
    const below = [...elements.filter((e) => e.category !== 'node-badge'), ...textOnly].filter((e) => e.fontSize > 0 && e.fontSize < 10.999).map((e) => ({ id: e.id, category: e.category, text: e.text, fontSize: e.fontSize }));
    const below12 = [...elements.filter((e) => !['node-badge', 'status-badge'].includes(e.category)), ...textOnly]
      .filter((e) => e.fontSize > 0 && e.fontSize < 11.95 && String(e.text || '').trim())
      .map((e) => ({ id: e.id, category: e.category, text: e.text, fontSize: e.fontSize }));
    const truncated = elements.filter((e) => e.truncated).map((e) => ({ id: e.id, category: e.category, text: e.text }));
    const dialog = document.querySelector('.settings-dialog');
    let settings = null;
    if (dialog) {
      const d = dialog.getBoundingClientRect();
      const textEls = [...dialog.querySelectorAll('*')].filter((el) => visible(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
      settings = {
        width: d.width, height: d.height,
        text: dialog.innerText.slice(0, 4000),
        below12: textEls.map((el) => ({ text: textOf(el), fontSize: fontClass(el) })).filter((x) => x.fontSize > 0 && x.fontSize < 11.999),
        truncated: textEls.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => textOf(el)),
      };
    }
    const coreNodes = [];
    if (core) {
      const cx = core.left + core.width / 2, cy = core.top + core.height / 2, radius = core.width / 2;
      for (const node of elements.filter((e) => e.category === 'node-badge')) {
        const nx = Math.max(node.box.left, Math.min(cx, node.box.right));
        const ny = Math.max(node.box.top, Math.min(cy, node.box.bottom));
        const distance = Math.hypot(nx - cx, ny - cy);
        const gap = distance - radius;
        coreNodes.push({ id: node.id, distance, radius, gap, inside: distance < radius, active: node.active, activeGapFail: node.active && gap < 12 });
      }
    }
    const nodeBoxes = elements.filter((e) => e.category === 'node-badge').map((e) => e.box);
    const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
      && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const brainParts = [];
    document.querySelectorAll('.brain-compact').forEach((nodeEl) => {
      const id = nodeEl.dataset.nodeId || '';
      const badgeEl = nodeEl.querySelector('.brain-badge-bg');
      const statusEl = nodeEl.querySelector('.brain-badge-status');
      const tagEl = nodeEl.querySelector('.brain-badge-cortex');
      const labelEl = nodeEl.querySelector('.brain-compact-name');
      const ringEl = nodeEl.querySelector('.brain-badge-quota');
      if (!badgeEl || !statusEl || !labelEl) return;
      const b = box(badgeEl), s = box(statusEl), t = tagEl ? box(tagEl) : null, l = box(labelEl);
      const center = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      const ringR = ringEl
        ? parseFloat(ringEl.getAttribute('r') || '26') * screenScale(ringEl)
          + (parseFloat(getComputedStyle(ringEl).strokeWidth) || 0) * screenScale(ringEl) / 2
        : b.width / 2;
      const statusCenter = { x: s.left + s.width / 2, y: s.top + s.height / 2 };
      const statusGap = Math.hypot(statusCenter.x - center.x, statusCenter.y - center.y) - s.width / 2 - ringR;
      const tagGap = t ? t.top - (center.y + ringR) : null;
      const labelGap = t ? l.top - t.bottom : null;
      const angle = Math.atan2(statusCenter.y - center.y, statusCenter.x - center.x) * 180 / Math.PI;
      const fails = [];
      if (statusGap < 1.5) fails.push('status-gap');
      if (t && tagGap < 1) fails.push('tag-gap');
      if (t && labelGap < 1) fails.push('label-gap');
      if (Math.abs(angle + 45) > 1) fails.push('status-angle');
      if (intersects(s, l)) fails.push('status-label-overlap');
      if (t && (intersects(s, t) || intersects(t, l))) fails.push('tag-overlap');
      brainParts.push({ id, statusGap, tagGap, labelGap, angle, fails });
    });
    const arms = [];
    if (core) {
      const coreCenter = { x: core.left + core.width / 2, y: core.top + core.height / 2 };
      const coreR = core.width / 2;
      const badgeMap = new Map();
      document.querySelectorAll('.brain-compact').forEach((nodeEl) => {
        const badgeEl = nodeEl.querySelector('.brain-badge-bg');
        if (!badgeEl) return;
        const bb = box(badgeEl);
        badgeMap.set(nodeEl.dataset.nodeId || '', { x: bb.left + bb.width / 2, y: bb.top + bb.height / 2, r: bb.width / 2 });
      });
      document.querySelectorAll('.brain-arm').forEach((armEl) => {
        const id = armEl.dataset.nodeId || '';
        const line = armEl.querySelector('.brain-arm-line');
        const target = badgeMap.get(id);
        const matrix = line?.getScreenCTM?.();
        if (!line || !target || !matrix) return;
        const total = line.getTotalLength();
        const points = [];
        for (let i = 0; i <= 80; i++) {
          const p = line.getPointAtLength(total * i / 80);
          const q = new DOMPoint(p.x, p.y).matrixTransform(matrix);
          points.push({ x: q.x, y: q.y });
        }
        const start = points[0], end = points[points.length - 1];
        const startErr = Math.abs(Math.hypot(start.x - coreCenter.x, start.y - coreCenter.y) - coreR);
        const endErr = Math.abs(Math.hypot(end.x - target.x, end.y - target.y) - target.r);
        let crossings = 0;
        for (const [otherId, badge] of badgeMap) {
          if (otherId === id) continue;
          if (points.some((p) => Math.hypot(p.x - badge.x, p.y - badge.y) < badge.r - 0.75)) crossings++;
        }
        let previousTurn = 0;
        let inflections = 0;
        for (let i = 1; i < points.length - 1; i++) {
          const ax = points[i].x - points[i - 1].x, ay = points[i].y - points[i - 1].y;
          const bx = points[i + 1].x - points[i].x, by = points[i + 1].y - points[i].y;
          const turn = ax * by - ay * bx;
          const sign = Math.abs(turn) > 0.001 ? Math.sign(turn) : 0;
          if (sign && previousTurn && sign !== previousTurn) inflections++;
          if (sign) previousTurn = sign;
        }
        const curveMid = points[Math.floor(points.length / 2)];
        const clockwise = (end.x - start.x) * (curveMid.y - start.y) - (end.y - start.y) * (curveMid.x - start.x) > 0;
        arms.push({ id, startErr, endErr, crossings, inflections, clockwise });
      });
    }
    const pop = document.querySelector('.dash-attention-pop, .dash-attention-dialog');
    const attentionText = pop ? [...pop.querySelectorAll('*')].filter((el) => visible(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) : [];
    const active = document.activeElement;
    const activeStyle = active ? getComputedStyle(active) : null;
    const attention = {
      open: !!pop,
      popover: !!document.querySelector('.dash-attention-pop'),
      text: pop ? pop.innerText.slice(0, 4000) : '',
      items: pop ? pop.querySelectorAll('.dash-attention-item').length : 0,
      buttons: pop ? pop.querySelectorAll('button').length : 0,
      below12: attentionText.map((el) => ({ text: textOf(el), fontSize: fontClass(el) })).filter((x) => x.fontSize > 0 && x.fontSize < 11.999),
      clipped: pop ? [...pop.querySelectorAll('.dash-attention-item, .dash-attention-title, .dash-attention-detail, .dash-attention-hint, .dash-attention-source, .dash-attention-footer, .dash-attention-header strong')]
        .filter((el) => visible(el) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)).map((el) => textOf(el)) : [],
      focus: pop && active && pop.contains(active) && activeStyle
        ? { label: active.getAttribute('aria-label') || textOf(active), outlineWidth: parseFloat(activeStyle.outlineWidth) || 0, outlineStyle: activeStyle.outlineStyle }
        : null,
    };
    const taskDrawer = document.querySelector('.dash-drawer.is-jobs');
    const taskPanel = {
      open: !!taskDrawer,
      cards: document.querySelectorAll('.task-card').length,
      groups: document.querySelectorAll('.task-group').length,
      detail: !!document.querySelector('.task-detail'),
      jobs: !!(document.querySelector('.tasks-jobs .ws-jobs') || document.querySelector('.tasks-jobs .ws-joblist')),
      tabs: [...document.querySelectorAll('.task-tabs button')].map((el) => textOf(el)),
      text: taskDrawer ? taskDrawer.innerText.slice(0, 6000) : '',
      below12: taskDrawer ? [...taskDrawer.querySelectorAll('*')]
        .filter((el) => visible(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
        .map((el) => ({ text: textOf(el), fontSize: fontClass(el) })).filter((x) => x.fontSize > 0 && x.fontSize < 11.999) : [],
      clipped: taskDrawer ? [...taskDrawer.querySelectorAll('.task-card, .task-card-top strong, .task-card-action, .task-detail-head h3, .task-detail-reason, .task-warning, .task-warning p, .task-footer-note')]
        .filter((el) => visible(el) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)).map((el) => textOf(el)) : [],
    };
    const svg = document.querySelector('.brain-svg');
    const layoutData = svg ? { viewBox: svg.getAttribute('viewBox'), layout: svg.getAttribute('data-layout'), rings: svg.getAttribute('data-rings'), width: svg.clientWidth, height: svg.clientHeight } : null;
    const coverage = nodeBoxes.length && canvas ? {
      width: (Math.max(...nodeBoxes.map((b) => b.right)) - Math.min(...nodeBoxes.map((b) => b.left))) / canvas.width,
      height: (Math.max(...nodeBoxes.map((b) => b.bottom)) - Math.min(...nodeBoxes.map((b) => b.top))) / canvas.height,
    } : { width: 0, height: 0 };
    const barEl = document.querySelector('.dash-statusbar-main');
    const barItems = [...document.querySelectorAll('.dash-statusbar-item')].map((el) => textOf(el));
    const expectedBar = ['CPU', 'RAM', 'GPU', 'VRAM', 'Disk'];
    const missingBarItems = barEl ? expectedBar.reduce((n, label, i) => n + ((barItems[i] || '').startsWith(label) ? 0 : 1), 0) : expectedBar.length;
    const runtimeElements = elements.filter((e) => e.category.startsWith('runtime'));
    const drawerEl = document.querySelector('.runtime-drawer');
    const drawerBox = drawerEl ? box(drawerEl) : null;
    const runtime = {
      bar: !!barEl,
      barText: barEl ? textOf(barEl) : '',
      barItems,
      missingBarItems,
      barOverflow: !!barEl && barEl.scrollWidth > barEl.clientWidth + 1,
      drawerOpen: !!drawerEl,
      drawerBox,
      viewportOverflow: runtimeElements.filter((e) => e.box.left < -1 || e.box.right > innerWidth + 1).map((e) => ({ id: e.id, category: e.category, text: e.text })),
      below12: runtimeElements.filter((e) => e.fontSize > 0 && e.fontSize < 11.999).map((e) => ({ id: e.id, category: e.category, text: e.text, fontSize: e.fontSize })),
      truncated: runtimeElements.filter((e) => e.truncated).map((e) => ({ id: e.id, category: e.category, text: e.text })),
    };
    return {
      state: ${JSON.stringify(state)}, width: ${width}, height: ${height},
      viewport: { width: innerWidth, height: innerHeight },
      elements, textOnly, overlaps, clips, below, below12, truncated, settings, coreNodes, brainParts, arms, coverage, layoutData, runtime, attention, taskPanel,
      canvas: canvas ? { left: canvas.left, top: canvas.top, width: canvas.width, height: canvas.height } : null,
    };
  })()`);
}

async function annotate(win, report) {
  await win.webContents.executeJavaScript(`(() => {
    const old = document.getElementById('render-audit-overlay');
    if (old) old.remove();
    const root = document.createElement('div');
    root.id = 'render-audit-overlay';
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const byId = new Map(${JSON.stringify(report.elements.map((e) => [e.id, e.box]))}.map(([id, b]) => [id, b]));
    const mark = (id, label) => {
      const b = byId.get(id); if (!b) return;
      const d = document.createElement('div');
      d.style.cssText = 'position:absolute;border:2px solid #ff3155;box-shadow:0 0 0 1px rgba(0,0,0,.8);left:' + b.left + 'px;top:' + b.top + 'px;width:' + b.width + 'px;height:' + b.height + 'px';
      const t = document.createElement('span');
      t.textContent = label;
      t.style.cssText = 'position:absolute;left:0;top:-16px;background:#ff3155;color:#fff;font:10px monospace;padding:1px 3px;white-space:nowrap';
      d.appendChild(t); root.appendChild(d);
    };
    for (const o of ${JSON.stringify(report.overlaps)}) { mark(o.a, 'A'); mark(o.b, 'B'); }
    document.body.appendChild(root);
  })()`);
}

async function auditLegend(win, report) {
  const hasButton = await win.webContents.executeJavaScript(`Boolean(document.querySelector('.brain-legend-btn'))`);
  if (!hasButton) return { open: false, ok: true, text: '', ringLabels: report.elements.filter((e) => e.category === 'ring-label').length };
  await win.webContents.executeJavaScript(`document.querySelector('.brain-legend-btn')?.click()`);
  await wait(120);
  const state = await win.webContents.executeJavaScript(`(() => {
    const p = document.querySelector('.brain-legend-popover');
    return { open: !!p, text: p ? p.innerText.replace(/\\s+/g, ' ').trim() : '', ringLabels: document.querySelectorAll('.brain-ring-label').length };
  })()`);
  await win.webContents.executeJavaScript(`document.querySelector('.brain-legend-btn')?.click()`);
  const needsEngine = report.elements.filter((e) => e.category === 'ring-label').length < 2;
  const text = state.text.toLowerCase();
  const ok = !needsEngine || (state.open && text.includes('fallback engines') && text.includes('workers'));
  return { ...state, ok };
}

async function run() {
  await fs.mkdir(outDir, { recursive: true });
  const viteBin = path.join(client, 'node_modules', 'vite', 'bin', 'vite.js');
  vite = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: client, stdio: 'ignore' });
  await waitForServer(`${URL}?state=idle`);
  await app.whenReady();
  await warmUp();

  const runs = [];
  for (const state of STATES) {
    for (const [width, height] of SIZES) {
      const win = new BrowserWindow({ width, height, useContentSize: true, enableLargerThanScreen: true, show: false, frame: false, webPreferences: { backgroundThrottling: false } });
      win.setContentSize(width, height);
      try {
        const fixture = state.startsWith('tasks') ? 'two-jobs' : state;
        const panel = state === 'tasks' ? 'tasks' : state === 'tasks-review' ? 'review' : state === 'tasks-jobs' ? 'jobs' : null;
        await win.loadURL(`${URL}?state=${fixture}${panel ? `&panel=${panel}` : ''}&noanim=1`);
        await waitForRendered(win, state);
        await wait(350);
        if (state.startsWith('attention-')) {
          win.focus();
          win.webContents.focus();
          await win.webContents.executeJavaScript(`document.querySelector('.dash-attention-pop button')?.focus()`);
          await wait(80);
        }
        const result = await auditPage(win, state, width, height);
        await annotate(win, result);
        const png = await win.capturePage();
        const name = `render-audit-${state}-${width}x${height}.png`;
        await writePng(path.join(outDir, name), png.toPNG());
        result.png = path.join('docs', 'audit', name);
        result.legend = await auditLegend(win, result);
        runs.push(result);
        const gapFails = result.coreNodes.filter((n) => n.activeGapFail).length;
        const partFails = result.brainParts.reduce((n, p) => n + p.fails.length, 0);
        const endpointFails = result.arms.filter((a) => a.startErr > 1 || a.endErr > 1).length;
        const crossFails = result.arms.filter((a) => a.crossings > 0).length;
        const inflectionFails = result.arms.filter((a) => a.inflections > 1).length;
        const directionFails = result.arms.filter((a) => !a.clockwise).length;
        const armsBad = endpointFails + crossFails + inflectionFails + directionFails;
        const settingsBad = result.settings ? result.settings.below12.length + result.settings.truncated.length + (state === 'settings' && !/Source warning/.test(result.settings.text) ? 1 : 0) : 0;
        const runtimeBad = state === 'settings' ? 0 : result.runtime.missingBarItems + (result.runtime.barOverflow ? 1 : 0) + result.runtime.below12.length + result.runtime.truncated.length + result.runtime.viewportOverflow.length;
        const expectedAttention = state === 'attention-many' ? 14 : state === 'attention-truth' ? 3 : state.startsWith('attention-') ? 1 : 0;
        // The first hidden 1166px window cannot take keyboard focus; the two
        // specified popover sizes still require a visible focus ring.
        const focusRequired = width >= 1366;
        const attentionBad = state.startsWith('attention-')
          ? (result.attention.open ? 0 : 1) + (result.attention.popover ? 0 : 1) + Math.abs(result.attention.items - expectedAttention)
            + result.attention.below12.length + result.attention.clipped.length + (focusRequired && !(result.attention.focus && result.attention.focus.outlineWidth >= 2 && result.attention.focus.outlineStyle !== 'none') ? 1 : 0)
            + (state === 'attention-truth' && !/recovered definition|malformed/i.test(result.attention.text) ? 1 : 0)
            + (state === 'attention-truth' && !/stale|16h/i.test(result.attention.text) ? 1 : 0)
          : 0;
        const taskBad = state.startsWith('tasks')
          ? (result.taskPanel.open ? 0 : 1) + (state === 'tasks' && result.taskPanel.cards < 5 ? 1 : 0)
            + (state === 'tasks-review' && !result.taskPanel.detail ? 1 : 0)
            + (state === 'tasks-jobs' && !result.taskPanel.jobs ? 1 : 0)
            + (state === 'tasks' && !/Task counts, not a work estimate/.test(result.taskPanel.text) ? 1 : 0)
            + (state === 'tasks-review' && !/Worker-reported claims/i.test(result.taskPanel.text) ? 1 : 0)
            + result.taskPanel.below12.length + result.taskPanel.clipped.length
          : 0;
        const bad = state === 'settings'
          ? settingsBad
          : result.overlaps.length + result.clips.length + result.below.length + result.below12.length + result.truncated.length + result.coreNodes.filter((n) => n.inside).length + gapFails + partFails + armsBad + (result.legend?.ok ? 0 : 1) + (width === 2560 && (result.coverage.width < 0.6 || result.coverage.height < 0.55) ? 1 : 0) + runtimeBad + attentionBad + taskBad;
        console.log(`${state} ${width}x${height}: overlaps=${result.overlaps.length} clips=${result.clips.length} below11=${result.below.length} below12=${result.below12.length} truncated=${result.truncated.length}${result.settings ? ` settings<12=${result.settings.below12.length} settingsTrunc=${result.settings.truncated.length}` : ''} coreInside=${result.coreNodes.filter((n) => n.inside).length} activeGap<12=${gapFails} partsBad=${partFails} armsBad=${armsBad} (endpoint=${endpointFails} cross=${crossFails} inflection=${inflectionFails} direction=${directionFails}) legend=${result.legend?.ok ? 'ok' : 'missing'} runtime=${result.runtime.barItems.length}bar/${result.runtime.drawerOpen ? 'open' : 'closed'} runtimeBad=${runtimeBad} attention=${result.attention.items}/${expectedAttention}${result.attention.open ? '' : ' closed'} attention<12=${result.attention.below12.length} attentionClip=${result.attention.clipped.length} focus=${result.attention.focus ? Math.round(result.attention.focus.outlineWidth) : 'none'} attentionBad=${attentionBad} taskOpen=${result.taskPanel.open ? 'yes' : 'no'} taskCards=${result.taskPanel.cards} taskBad=${taskBad} coverage=${(result.coverage.width * 100).toFixed(0)}%/${(result.coverage.height * 100).toFixed(0)}% ${bad ? 'FAIL' : 'PASS'}`);
      } finally { win.destroy(); }
    }
  }
  for (const [width, height] of SHARD === 1 ? [[1366, 768], [2560, 1392]] : []) {
    const state = 'runtime-open';
    const win = new BrowserWindow({ width, height, useContentSize: true, enableLargerThanScreen: true, show: false, frame: false, webPreferences: { backgroundThrottling: false } });
    win.setContentSize(width, height);
    try {
      await win.loadURL(`${URL}?state=two-jobs&runtime=open&noanim=1`);
      await waitForRendered(win, state);
      await wait(350);
      const result = await auditPage(win, state, width, height);
      const png = await win.capturePage();
      const name = `render-audit-${state}-${width}x${height}.png`;
      await writePng(path.join(outDir, name), png.toPNG());
      result.png = path.join('docs', 'audit', name);
      runs.push(result);
      const drawerNarrow = !!result.runtime.drawerBox && result.runtime.drawerBox.width < 700;
      const bad = result.runtime.missingBarItems + (result.runtime.barOverflow ? 1 : 0) + result.runtime.below12.length + result.runtime.truncated.length + result.runtime.viewportOverflow.length + (result.runtime.drawerOpen ? 0 : 1) + (drawerNarrow ? 1 : 0);
      console.log(`runtime-open ${width}x${height}: bar=${result.runtime.barItems.length} items drawer=${result.runtime.drawerOpen ? 'open' : 'missing'} width=${result.runtime.drawerBox ? Math.round(result.runtime.drawerBox.width) : 0} overflow=${result.runtime.viewportOverflow.length} below12=${result.runtime.below12.length} truncated=${result.runtime.truncated.length} ${bad ? 'FAIL' : 'PASS'}`);
    } finally { win.destroy(); }
  }
  const counts = {};
  for (const run of runs) {
    const add = (key) => { counts[key] = (counts[key] || 0) + 1; };
    const runtimeOpen = run.state === 'runtime-open';
    if (!runtimeOpen) {
    run.overlaps.forEach(() => add('overlap'));
    run.clips.forEach(() => add('clip'));
    run.below.forEach(() => add('text<11'));
    run.below12.forEach(() => add('text<12'));
    run.truncated.forEach(() => add('truncated'));
    if (run.settings) {
      run.settings.below12.forEach(() => add('settings-text<12'));
      run.settings.truncated.forEach(() => add('settings-truncated'));
    }
    run.coreNodes.filter((n) => n.inside).forEach(() => add('core-inside'));
    run.coreNodes.filter((n) => n.activeGapFail).forEach(() => add('active-gap<12'));
    run.brainParts.forEach((p) => p.fails.forEach((f) => add('brain-' + f)));
    run.arms.filter((a) => a.startErr > 1).forEach(() => add('arm-start-off-ring'));
    run.arms.filter((a) => a.endErr > 1).forEach(() => add('arm-end-off-badge'));
    run.arms.filter((a) => a.crossings > 0).forEach(() => add('arm-crosses-badge'));
    run.arms.filter((a) => a.inflections > 1).forEach(() => add('arm-inflection>1'));
    run.arms.filter((a) => !a.clockwise).forEach(() => add('arm-wrong-direction'));
    if (run.legend && run.legend.ok === false) add('legend-missing');
    run.attention.below12.forEach(() => add('attention-text<12'));
    run.attention.clipped.forEach(() => add('attention-clipped'));
    if (run.state.startsWith('attention-') && !run.attention.open) add('attention-missing');
    if (run.state.startsWith('attention-') && run.width >= 1366 && !run.attention.focus) add('attention-focus-missing');
    if (run.state.startsWith('attention-') && run.width >= 1366 && run.attention.focus && (run.attention.focus.outlineWidth < 2 || run.attention.focus.outlineStyle === 'none')) add('attention-focus-invisible');
    if (run.state === 'attention-one' && run.attention.items !== 1) add('attention-one-count');
    if (run.state === 'attention-many' && run.attention.items !== 14) add('attention-many-count');
    if (run.state === 'attention-long' && run.attention.items !== 1) add('attention-long-count');
    if (run.state === 'attention-truth' && run.attention.items !== 3) add('attention-truth-count');
    if (run.state === 'attention-truth' && !/recovered definition|malformed/i.test(run.attention.text)) add('attention-truth-warning');
    if (run.state === 'attention-truth' && !/stale|16h/i.test(run.attention.text)) add('attention-truth-stale');
    if (run.state === 'settings' && !/Source warning/.test(run.settings?.text || '')) add('settings-source-warning');
    if (run.state.startsWith('tasks')) {
      run.taskPanel.below12.forEach(() => add('task-text<12'));
      run.taskPanel.clipped.forEach(() => add('task-clipped'));
      if (!run.taskPanel.open) add('task-panel-missing');
      if (run.state === 'tasks' && run.taskPanel.cards < 5) add('task-cards-missing');
      if (run.state === 'tasks-review' && !run.taskPanel.detail) add('task-review-missing');
      if (run.state === 'tasks-jobs' && !run.taskPanel.jobs) add('task-jobs-missing');
    }
    if (run.width === 2560 && !run.settings && (run.coverage.width < 0.6 || run.coverage.height < 0.55)) add('coverage<60/55');
    }
    run.runtime.below12.forEach(() => add('runtime-text<12'));
    run.runtime.truncated.forEach(() => add('runtime-truncated'));
    run.runtime.viewportOverflow.forEach(() => add('runtime-viewport-overflow'));
    if (runtimeOpen && run.runtime.drawerBox && run.runtime.drawerBox.width < 700) add('runtime-drawer-narrow');
    if (run.state !== 'settings') {
      for (let i = 0; i < run.runtime.missingBarItems; i++) add('runtime-bar-item');
      if (run.runtime.barOverflow) add('runtime-bar-overflow');
    }
    if (runtimeOpen && !run.runtime.drawerOpen) add('runtime-drawer-missing');
  }
  const report = { generatedAt: new Date().toISOString(), runs, counts };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nWrote ${reportPath}`);
  console.log('FAILURE COUNTS', counts);
  // 3.1.5: fail on regressions against the committed baseline, not on every known problem.
  const baselinePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'render-audit-baseline.json');
  if (process.argv.includes('--update-baseline')) {
    await fs.writeFile(baselinePath, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`Baseline updated: ${baselinePath}`);
  }
  const worse = compareToBaseline(counts, JSON.parse(await fs.readFile(baselinePath, 'utf8')));
  if (worse.length) console.log(`WORSE THAN BASELINE\n${worse.join('\n')}`);
  else console.log('No regressions against the baseline.');
  await stopVite();
  app.exit(worse.length ? 1 : 0);
}

app.on('window-all-closed', () => {});
run().catch(async (error) => { console.error(error); await stopVite(); app.exit(1); });
