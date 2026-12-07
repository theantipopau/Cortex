// Cortex phone app (3.1.6). Tabs: Needs you, Chat, JARVIS, Jobs. Plain ES module, no build step.
// The pure helpers at the top are exported for node:test; everything that touches the page runs
// only in a browser. Every piece of data reaches the page through esc(): no raw innerHTML from data.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ESC[c]);
const arr = (v) => (Array.isArray(v) ? v : []);
const openMatters = (n) => arr(n && n.attention).filter((a) => !a.state || a.state === 'active' || a.state === 'open');
const ago = (t) => {
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** Open attention matters plus open decision cards. */
export function needsBadge(needs) {
  return openMatters(needs).length + arr(needs && needs.decisions).length;
}

/** Needs you: matters and decisions first, then Working now. readOnly (offline copy) has no buttons. */
export function renderNeeds(needs, { readOnly = false, focus = null } = {}) {
  const isFocus = (kind, id) => !!(focus && focus.kind === kind && focus.id === id);
  const matters = openMatters(needs).map((a) => `<article class="card ${esc(a.severity)}${isFocus('attention', a.id) ? ' focused' : ''}" data-item="attention:${esc(a.id)}">
  <div class="title">${esc(a.title)}</div>${a.detail ? `<div class="detail">${esc(a.detail)}</div>` : ''}
  <div class="meta">${esc(a.severity)}</div>
  ${readOnly ? '' : `<div class="row"><button type="button" class="btn" data-ack="${esc(a.id)}">Acknowledge</button><button type="button" class="btn" data-talk="attention:${esc(a.id)}">Hear it</button></div>`}
</article>`);
  const decisions = arr(needs && needs.decisions).map((d) => `<article class="card${d.blocking ? ' blocking' : ''}${isFocus('decision', d.id) ? ' focused' : ''}" data-item="decision:${esc(d.id)}">
  <div class="meta">${esc(d.id)}${d.blocking ? ' · blocking' : ''}</div>
  <div class="title">${esc(d.question)}</div>
  ${readOnly
    ? `<div class="detail">${arr(d.options).map((o) => esc(o.label)).join(' · ')}</div>`
    : `<div class="row">${arr(d.options).map((o) => `<button type="button" data-decide="${esc(d.id)}" data-option="${esc(o.id)}" class="btn${o.id === d.recommended ? ' recommended' : ''}">${esc(o.label)}${o.id === d.recommended ? ' ✓' : ''}</button>`).join('')}<button type="button" class="btn" data-talk="decision:${esc(d.id)}">Hear it</button></div>`}
</article>`);
  const running = arr(needs && needs.running).map((j) => `<article class="card"><div class="title">${esc(j.task)}</div><div class="meta"><span class="live">●</span> ${esc(j.worker)} · ${esc(ago(j.startedAt))}</div></article>`);
  const top = [...matters, ...decisions];
  return `${top.length ? top.join('') : '<p class="empty">Nothing needs you.</p>'}
<h2>Working now</h2>${running.length ? running.join('') : '<p class="empty">No jobs running.</p>'}`;
}

/** The Cortex conversation, same message shape as the desktop chat. */
export function renderChat(messages) {
  const list = arr(messages);
  if (!list.length) return '<p class="hint">No messages yet.</p>';
  return list.map((m) => {
    const role = ['user', 'cortex', 'app', 'tool'].includes(m && m.role) ? m.role : 'app';
    const text = role === 'tool' ? `${m.label || m.name || 'tool'}${m.error ? ' (failed)' : ''}` : m.text;
    return `<p class="msg ${role}">${esc(text)}</p>`;
  }).join('');
}

/** Recent jobs: state, worker, time and summary. */
export function renderJobs(jobs) {
  const list = arr(jobs).slice().reverse();
  if (!list.length) return '<p class="empty">No jobs yet.</p>';
  return list.map((j) => `<article class="card">
  <div class="title">${esc(j.task)}</div>
  <div class="meta">${j.state === 'running' ? '<span class="live">●</span> ' : ''}${esc(j.state)} · ${esc(j.worker)} · ${esc(ago(j.endedAt || j.startedAt))}</div>
  ${j.summary ? `<div class="detail">${esc(j.summary)}</div>` : ''}
</article>`).join('');
}

/** "?open=decision:D-12" -> { kind, id }. */
export function parseOpen(search) {
  const v = new URLSearchParams(search || '').get('open') || '';
  const m = /^(decision|attention|run):(.{1,160})$/.exec(v);
  return m ? { kind: m[1], id: m[2] } : null;
}

// ---------------------------------------------------------------------------------------------
// Browser only below.

const TOKEN = 'cortex-phone-token';
const NEEDS = 'cortex-needs';
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } },
};

function boot() {
  const $ = (id) => document.getElementById(id);
  let token = ls.get(TOKEN);
  let tab = 'needs';
  let needs = null;
  let focus = parseOpen(location.search);
  let ctx = null;

  const status = (t) => { $('status').textContent = t; };
  const offline = (on) => { $('offline').hidden = !on; };
  function show(paired) { $('pair').hidden = paired; $('app').hidden = !paired; $('tabs').hidden = !paired; }

  async function api(path, opts = {}) {
    let r;
    try {
      r = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    } catch { throw Object.assign(new Error('Cortex is not reachable'), { offline: true }); }
    let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
    if (r.status === 401 && path !== '/api/pair') { token = null; ls.set(TOKEN, null); show(false); status('not paired'); }
    if (r.status >= 502 && r.status <= 504 && !j.error) throw Object.assign(new Error('Cortex is not reachable'), { offline: true });
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    offline(false);
    return j;
  }
  const post = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  function select(name) {
    tab = name;
    for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false');
    for (const s of document.querySelectorAll('.tab')) s.hidden = s.id !== `tab-${name}`;
    if (name === 'needs') loadNeeds();
    if (name === 'chat') loadChat();
    if (name === 'jobs') loadJobs();
  }

  function drawNeeds(n, readOnly) {
    $('needs').innerHTML = renderNeeds(n, { readOnly, focus });
    const count = needsBadge(n);
    $('badge').textContent = String(count);
    $('badge').hidden = count === 0;
    if (focus) { const el = document.querySelector(`[data-item="${CSS.escape(`${focus.kind}:${focus.id}`)}"]`); if (el) el.scrollIntoView({ block: 'center' }); }
  }

  async function loadNeeds() {
    try {
      needs = await api('/api/needs');
      ls.set(NEEDS, JSON.stringify(needs));
      drawNeeds(needs, false);
      status('ready');
    } catch (e) {
      if (!e.offline) { status(e.message); return; }
      offline(true); status('offline');
      let last = null; try { last = JSON.parse(ls.get(NEEDS) || 'null'); } catch { /* corrupt copy */ }
      needs = last;
      drawNeeds(last || {}, true);
    }
  }

  async function loadChat() {
    try {
      const { messages } = await api('/api/chat');
      const box = $('chat');
      const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      box.innerHTML = renderChat(messages);
      if (atEnd) $('tab-chat').scrollTop = $('tab-chat').scrollHeight;
    } catch (e) { if (e.offline) offline(true); else status(e.message); }
  }

  async function loadJobs() {
    try { $('jobs').innerHTML = renderJobs((await api('/api/jobs')).jobs); } catch (e) { if (e.offline) offline(true); else status(e.message); }
  }

  // Alerts: iOS allows Web Push only for a Home Screen app, and only after a tap.
  function base64Key(s) {
    const b = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(b, (c) => c.charCodeAt(0));
  }
  async function drawAlerts() {
    const box = $('alerts');
    const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      box.innerHTML = ios && !standalone
        ? '<div class="card"><div class="title">Get alerts on this iPhone</div><ol><li>Tap the Share button in Safari.</li><li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open Cortex from the Home Screen and tap <b>Turn on alerts</b>.</li></ol></div>'
        : '';
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    box.innerHTML = sub ? '' : '<button type="button" class="btn primary" id="alertsOn">Turn on alerts</button>';
    if (!sub) $('alertsOn').addEventListener('click', enableAlerts);
  }
  async function enableAlerts() {
    try {
      if ((await Notification.requestPermission()) !== 'granted') { status('alerts not allowed'); return; }
      const { key } = await api('/api/push/key');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64Key(key) });
      await post('/api/push/subscribe', { subscription: sub.toJSON() });
      status('alerts on');
      drawAlerts();
    } catch (e) { status(e.message); }
  }

  // Needs you actions. A tap on an option is the answer; the phone never sets an "always" rule.
  $('needs').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.ack) { b.disabled = true; await post('/api/ack', { id: b.dataset.ack }); }
      else if (b.dataset.decide) { b.disabled = true; await post('/api/decide', { id: b.dataset.decide, optionId: b.dataset.option }); }
      else if (b.dataset.talk) { const [kind, ...rest] = b.dataset.talk.split(':'); audioCtx(); hear({ kind, id: rest.join(':') }); return; }
      loadNeeds();
    } catch (err) { b.disabled = false; status(err.message); }
  });

  $('chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = $('chatText').value.trim();
    if (!t) return;
    try { await post('/api/chat', { text: t }); $('chatText').value = ''; setTimeout(loadChat, 800); } catch (err) { status(err.message); }
  });

  for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => select(b.dataset.tab));

  // JARVIS: hold to talk, the same voice polish as the desktop (voiceFx.ts jarvisChain).
  function jarvisChain(c) {
    const f = (type, freq, gain, q) => { const n = c.createBiquadFilter(); n.type = type; n.frequency.value = freq; if (gain != null) n.gain.value = gain; if (q != null) n.Q.value = q; return n; };
    const hp = f('highpass', 110); const body = f('peaking', 220, 2, 0.9); const presence = f('peaking', 3200, 3.5, 1.1); const air = f('highshelf', 9000, 2.5);
    const delay = c.createDelay(0.05); delay.delayTime.value = 0.014;
    const lfo = c.createOscillator(); lfo.frequency.value = 0.6; const depth = c.createGain(); depth.gain.value = 0.0015; lfo.connect(depth); depth.connect(delay.delayTime); lfo.start();
    const wet = c.createGain(); wet.gain.value = 0.22;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.2;
    hp.connect(body); body.connect(presence); presence.connect(air); air.connect(comp); air.connect(delay); delay.connect(wet); wet.connect(comp);
    return { input: hp, output: comp };
  }
  function audioCtx() {
    if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (C) ctx = new C(); }
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  function speakFallback(text, done) {
    if (!('speechSynthesis' in window) || !text) { if (done) done(); return; }
    const u = new SpeechSynthesisUtterance(text);
    const voices = speechSynthesis.getVoices();
    const v = voices.find((x) => /en-GB/i.test(x.lang) && /male|daniel|arthur|george/i.test(x.name)) || voices.find((x) => /en-GB/i.test(x.lang));
    if (v) u.voice = v;
    u.lang = 'en-GB'; u.rate = 0.95;
    if (done) { u.onend = done; u.onerror = done; }
    speechSynthesis.speak(u);
  }
  function play(url, text, done) {
    const c = audioCtx();
    if (!url || !c) { speakFallback(text, done); return; }
    const a = new Audio(url);
    try {
      const src = c.createMediaElementSource(a); const chain = jarvisChain(c); const an = c.createAnalyser(); an.fftSize = 512;
      src.connect(chain.input); chain.output.connect(an); an.connect(c.destination);
      const data = new Uint8Array(an.fftSize); let raf = 0; let smooth = 0;
      const tick = () => { an.getByteTimeDomainData(data); let s = 0; for (const v of data) { const x = (v - 128) / 128; s += x * x; } smooth = smooth * 0.7 + Math.min(1, Math.sqrt(s / data.length) * 3.2) * 0.3; document.documentElement.style.setProperty('--level', smooth.toFixed(3)); raf = requestAnimationFrame(tick); };
      const stop = () => { cancelAnimationFrame(raf); document.documentElement.style.setProperty('--level', '0'); if (done) done(); };
      a.addEventListener('ended', stop); a.addEventListener('error', stop);
      raf = requestAnimationFrame(tick);
    } catch { if (done) a.addEventListener('ended', done); }
    a.play().catch(() => speakFallback(text, done));
  }
  function say(cls, text) {
    const hint = $('log').querySelector('.hint'); if (hint) hint.remove();
    const p = document.createElement('p'); p.className = `msg ${cls}`; p.textContent = text;
    $('log').appendChild(p); $('tab-jarvis').scrollTop = $('tab-jarvis').scrollHeight;
  }

  async function ask(body, headers) {
    $('talk').disabled = true; status('thinking…');
    try {
      const j = await api('/api/ask', { method: 'POST', headers, body });
      if (j.heard) say('user', j.heard);
      say('cortex', j.reply);
      play(j.audio, j.reply);
      status(j.speakError ? `voice: ${j.speakError}` : 'ready');
    } catch (e) { say('err', e.message); status('ready'); } finally { $('talk').disabled = false; }
  }

  // Voice replies about the item in focus (an alert opened, or "Hear it" tapped). Acknowledge acts
  // at once; a decision answer is read back and applies only on yes; other words message Cortex.
  // With nothing in focus the mic asks JARVIS about Cortex as before.
  let talking = null; // { kind, id } JARVIS is talking about
  let confirmToken = null;
  const itemOf = (f) => {
    if (!f || !needs) return null;
    if (f.kind === 'attention') return arr(needs.attention).find((a) => a.id === f.id) || null;
    if (f.kind === 'decision') return arr(needs.decisions).find((d) => d.id === f.id) || null;
    return null;
  };
  const readOut = (f, it) => (f.kind === 'decision'
    ? `${it.question} The options are: ${arr(it.options).map((o, i) => `option ${i + 1}, ${o.label}${o.id === it.recommended ? ', which I recommend' : ''}`).join('; ')}.`
    : `${it.title}.${it.detail ? ` ${it.detail}` : ''}`);
  async function speakText(text, done) {
    try { const { audio } = await post('/api/speak', { text: text.slice(0, 600) }); play(audio, text, done); } catch { speakFallback(text, done); }
  }
  function drawFocus() {
    const box = $('focus');
    const it = itemOf(talking);
    if (!talking || !it) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = `<div class="meta">${esc(talking.kind === 'decision' ? `Decision ${talking.id}` : 'Matter')}</div><div class="title">${esc(it.question || it.title)}</div>
${confirmToken ? '<div class="row"><button type="button" class="btn primary" data-confirm="yes">Yes</button><button type="button" class="btn" data-confirm="no">No</button></div>' : ''}
<div class="row"><button type="button" class="btn" data-clear="1">Done talking about this</button></div>`;
    $('talk').innerHTML = confirmToken ? 'HOLD TO<br>SAY YES / NO' : 'HOLD<br>TO REPLY';
  }
  function clearTalk() { talking = null; confirmToken = null; drawFocus(); $('talk').innerHTML = 'HOLD<br>TO TALK'; }
  async function sendVoice(body, headers, query) {
    $('talk').disabled = true; status('thinking…');
    try {
      const j = await api(`/api/voice${query || ''}`, { method: 'POST', headers, body });
      if (j.heard) say('user', j.heard);
      if (j.say) say('cortex', j.say);
      confirmToken = j.kind === 'confirm' ? j.confirm : null;
      if (j.kind === 'ack' || j.kind === 'done' || j.kind === 'cancelled' || j.kind === 'failed') { talking = null; loadNeeds(); }
      drawFocus();
      if (!talking) $('talk').innerHTML = 'HOLD<br>TO TALK';
      play(j.audio, j.say);
      status('ready');
    } catch (e) { say('err', e.message); status('ready'); } finally { $('talk').disabled = false; }
  }
  const jarvis = {
    onAudio: (blob, kind) => {
      if (!talking) return ask(blob, { 'content-type': kind });
      const q = confirmToken ? `?confirm=${encodeURIComponent(confirmToken)}` : `?kind=${encodeURIComponent(talking.kind)}&id=${encodeURIComponent(talking.id)}`;
      return sendVoice(blob, { 'content-type': kind }, q);
    },
    onText: (t) => {
      if (!talking) return ask(JSON.stringify({ text: t }), { 'content-type': 'application/json' });
      return sendVoice(JSON.stringify(confirmToken ? { text: t, confirm: confirmToken } : { text: t, focus: talking }), { 'content-type': 'application/json' });
    },
  };
  $('focus').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    audioCtx();
    if (b.dataset.clear) clearTalk();
    else if (b.dataset.confirm && confirmToken) sendVoice(JSON.stringify(b.dataset.confirm === 'yes' ? { yes: true, confirm: confirmToken } : { text: 'no', confirm: confirmToken }), { 'content-type': 'application/json' });
  });
  // Hear it: JARVIS reads the item, then the mic is ready for a reply (iOS needs this tap first).
  function hear(f) {
    const it = itemOf(f);
    if (!it) { status('That item is gone.'); return; }
    talking = f; confirmToken = null;
    $('prompt').hidden = true;
    select('jarvis');
    drawFocus();
    const text = readOut(f, it);
    say('cortex', text);
    speakText(text);
  }
  // An alert opened: Needs you on that item, with JARVIS's offer to read it.
  function openItem(item) {
    focus = item;
    select('needs');
    const box = $('prompt');
    if (item.kind === 'run') { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<div class="title">Cortex draws your attention to a matter. Would you like to hear it, Sir?</div><div class="row"><button type="button" class="btn primary" data-hear="1">Yes</button><button type="button" class="btn" data-show="1">No, show me</button></div>';
  }
  $('prompt').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    audioCtx();
    if (b.dataset.hear && focus) hear(focus);
    else $('prompt').hidden = true;
  });

  let rec = null; let chunks = [];
  const mime = () => ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
  async function startRec(e) {
    if (e) e.preventDefault();
    audioCtx();
    if (rec || $('talk').disabled) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) { say('err', 'This browser cannot record here. Open Cortex through its https:// Tailscale address, or type instead.'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = mime(); chunks = [];
      rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const kind = (rec.mimeType || type || 'audio/webm').split(';')[0]; rec = null;
        $('talk').classList.remove('rec');
        const blob = new Blob(chunks, { type: kind });
        if (blob.size < 800) { status('too short: hold while you speak'); return; }
        jarvis.onAudio(blob, kind);
      };
      rec.start(); $('talk').classList.add('rec'); status('listening…');
    } catch { say('err', 'Microphone blocked. Allow it for this page, or type instead.'); }
  }
  function endRec(e) { if (e) e.preventDefault(); if (rec && rec.state === 'recording') rec.stop(); }
  $('talk').addEventListener('pointerdown', startRec);
  $('talk').addEventListener('pointerup', endRec);
  $('talk').addEventListener('pointercancel', endRec);
  $('talk').addEventListener('pointerleave', endRec);
  $('typed').addEventListener('submit', (e) => {
    e.preventDefault(); audioCtx();
    const t = $('text').value.trim(); if (!t) return;
    $('text').value = '';
    jarvis.onText(t);
  });

  $('pairBtn').addEventListener('click', async () => {
    try {
      const j = await post('/api/pair', { code: $('code').value.trim(), name: $('name').value.trim() || 'iPhone' });
      token = j.token; ls.set(TOKEN, token); show(true); status(`paired as ${j.name}`);
      start();
    } catch (e) { status(e.message); }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => { const it = e.data && parseOpen(`?open=${e.data.open || ''}`); if (it) openItem(it); });
  }

  function start() {
    if (focus) openItem(focus); else select('needs');
    drawAlerts().catch(() => {});
    setInterval(() => {
      if (document.hidden) return;
      if (tab === 'needs') loadNeeds();
      else if (tab === 'chat') loadChat();
    }, 15000);
  }

  if (!token) { show(false); status('not paired'); } else { show(true); start(); }
}

if (typeof document !== 'undefined') boot();
