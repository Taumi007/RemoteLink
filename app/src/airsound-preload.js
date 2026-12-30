'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('airsound', { ready: () => ipcRenderer.send('airsound-ready'), on: (cb) => { ipcRenderer.on('airsound', (_, sec, d) => cb(sec, d)); }, pcm: (d, sec) => ipcRenderer.send('airsound-pcm', d, sec) });
