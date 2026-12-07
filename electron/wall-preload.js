'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['wall:state', 'wall:prefs', 'wall:connection']);

// Read-only surface: hydration, one revisioned update stream, presentation
// preferences and a close request. There is deliberately no pty, job, project,
// settings, Attention or filesystem method here.
contextBridge.exposeInMainWorld('cortexWall', Object.freeze({
  ready: () => ipcRenderer.invoke('wall:ready'),
  hydrate: () => ipcRenderer.invoke('wall:hydrate'),
  close: () => ipcRenderer.invoke('wall:request-close'),
  onState(cb) {
    if (typeof cb !== 'function') return () => {};
    const h = (_event, payload) => cb(payload);
    ipcRenderer.on('wall:state', h);
    return () => ipcRenderer.removeListener('wall:state', h);
  },
  onPrefs(cb) {
    if (typeof cb !== 'function') return () => {};
    const h = (_event, payload) => cb(payload);
    ipcRenderer.on('wall:prefs', h);
    return () => ipcRenderer.removeListener('wall:prefs', h);
  },
  onConnection(cb) {
    if (typeof cb !== 'function') return () => {};
    const h = (_event, payload) => cb(payload);
    ipcRenderer.on('wall:connection', h);
    return () => ipcRenderer.removeListener('wall:connection', h);
  },
  channels: Object.freeze([...EVENTS]),
}));
