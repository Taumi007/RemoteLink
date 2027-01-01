'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = async (ch, ...a) => { const r = await ipcRenderer.invoke(ch, ...a); if (r.error) throw new Error(r.error); return r.value; };
contextBridge.exposeInMainWorld('api', {
  call,
  on: (ch, cb) => { if (['home', 'session', 'chan', 'panel'].includes(ch)) ipcRenderer.on(ch, (_, ...a) => cb(...a)); },
  chanSend: (id, d) => ipcRenderer.send('chan-send', id, d),
  panelVoice: (id, d, kind = 1) => ipcRenderer.send('panel-voice', id, d, kind),
  chanClose: (id) => ipcRenderer.send('chan-close', id),
  pathOf: (f) => webUtils.getPathForFile(f),
});
