'use strict';

// Phone answers without any Home Assistant setup beyond the notify service.
// The decision push carries buttons named CORTEX_<id>_<optionId>. When one is
// tapped, the HA companion app fires mobile_app_notification_action; this
// listens for that event over HA's WebSocket API and answers the card. The old
// route (an HA automation writing "decide D-n k" into input_text) still works.
//
// The token only goes in the auth message; nothing here logs it.
const ACTION_RE = /^CORTEX_(D-\d+)_(\d)$/;
const BACKOFF = [5000, 15000, 30000, 60000];

function wsUrl(base) {
  const u = new URL(`${String(base).replace(/\/+$/, '')}/api/websocket`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.href;
}

function createHaActions({
  getConfig, onDecide, WebSocketImpl = globalThis.WebSocket,
  setT = setTimeout, clearT = clearTimeout, log = (m) => console.warn(m),
}) {
  let ws = null;
  let timer = null;
  let tries = 0;
  let stopped = true;
  let state = 'off'; // off | connecting | listening | auth-failed | error

  const retry = () => {
    if (stopped || timer) return;
    const ms = BACKOFF[Math.min(tries, BACKOFF.length - 1)];
    tries += 1;
    timer = setT(() => { timer = null; connect(); }, ms);
    if (timer && timer.unref) timer.unref();
  };

  function connect() {
    if (stopped || ws) return;
    const c = getConfig();
    if (!c || !c.url || !c.token || !c.notifyService || typeof WebSocketImpl !== 'function') { state = 'off'; return; }
    state = 'connecting';
    let sock;
    try { sock = new WebSocketImpl(wsUrl(c.url)); } catch { state = 'error'; retry(); return; }
    ws = sock;
    sock.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (m.type === 'auth_required') sock.send(JSON.stringify({ type: 'auth', access_token: c.token }));
      else if (m.type === 'auth_invalid') { state = 'auth-failed'; stopped = true; try { sock.close(); } catch { /* gone */ } }
      else if (m.type === 'auth_ok') sock.send(JSON.stringify({ id: 1, type: 'subscribe_events', event_type: 'mobile_app_notification_action' }));
      else if (m.type === 'result' && m.id === 1) { state = m.success ? 'listening' : 'error'; if (m.success) tries = 0; }
      else if (m.type === 'event') {
        const action = m.event && m.event.data && m.event.data.action;
        const hit = ACTION_RE.exec(String(action || ''));
        if (!hit) return; // other apps' buttons
        Promise.resolve().then(() => onDecide(hit[1], hit[2]))
          .catch((e) => log(`phone answer ${hit[1]} ignored: ${e && e.message ? e.message : e}`));
      }
    };
    sock.onclose = () => { if (ws === sock) ws = null; if (state !== 'auth-failed') { state = stopped ? 'off' : 'error'; retry(); } };
    sock.onerror = () => { /* onclose follows */ };
  }

  return {
    start() { stopped = false; tries = 0; connect(); },
    stop() { stopped = true; if (timer) { clearT(timer); timer = null; } if (ws) { try { ws.close(); } catch { /* gone */ } ws = null; } state = 'off'; },
    /** Call after the HA settings change. */
    restart() { this.stop(); this.start(); },
    status: () => state,
  };
}

module.exports = { createHaActions, ACTION_RE, wsUrl };
