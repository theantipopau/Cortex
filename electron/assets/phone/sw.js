'use strict';
// Cortex phone app service worker: keeps the shell for offline starts and shows Web Push alerts.
// It never caches /api/* (data stays on the PC; the page keeps its own last Needs you copy).
const CACHE = 'cortex-shell-v1';
const SHELL = ['/', '/app.js', '/app.css', '/manifest.webmanifest', '/icons/apple-touch-icon.png', '/icons/cortex-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first for the shell so an update shows at once; the cache only when the PC is unreachable.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && (SHELL.includes(url.pathname) || url.pathname.startsWith('/fonts/'))) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match('/'))));
});

self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { /* not JSON */ }
  const kind = ['decision', 'attention', 'run'].includes(p.kind) ? p.kind : 'attention';
  const id = String(p.id || '');
  const title = String(p.title || 'Cortex needs you').slice(0, 80);
  e.waitUntil(self.registration.showNotification(title, { body: 'Cortex', data: { id, kind }, tag: `${kind}:${id}`, icon: '/icons/cortex-512.png' }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const target = `/?open=${encodeURIComponent(`${d.kind}:${d.id}`)}`;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) { open.postMessage({ open: `${d.kind}:${d.id}` }); return open.focus(); }
    return self.clients.openWindow(target);
  }));
});
