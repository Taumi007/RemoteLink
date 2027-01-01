'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// Zwei Fenster nutzen dies: die Übertragung auf Fernseher und der Mitschnitt auf die Platte
const rec = location.pathname === '/recorder.html';
contextBridge.exposeInMainWorld('capture', {
  ready: () => ipcRenderer.invoke(rec ? 'record-ready' : 'capture-ready'),
  on: (cb) => { ipcRenderer.on('capture-cmd', (_, c) => cb(c)); },
  send: (...a) => ipcRenderer.send(rec ? 'record-data' : 'capture-data', ...a),
});
