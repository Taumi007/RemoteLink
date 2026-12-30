'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('capture', {
  ready: () => ipcRenderer.invoke('capture-ready'),
  on: (cb) => { ipcRenderer.on('capture-cmd', (_, c) => cb(c)); },
  send: (type, flags, data) => ipcRenderer.send('capture-data', type, flags, data),
});
