'use strict';
// Ton für AirPlay: Opus vom Server geht durch ein unsichtbares Fenster (nur Chromium kann ihn hier auspacken)
const { BrowserWindow, ipcMain } = require('electron'); const path = require('path'); const open = new Set();
const of = (e) => [...open].find((s) => !s.win.isDestroyed() && s.win.webContents === e.sender);
ipcMain.on('airsound-ready', (e) => { const s = of(e); if (s) s.ready = true; });
ipcMain.on('airsound-pcm', (e, d, sec) => { const s = of(e); if (s && s.cb && d.byteLength) { const b = new Uint8Array(d); s.cb(new Int16Array(b.buffer, 0, b.byteLength >> 1), sec); } });
class AirSound {
  constructor(viewer) {
    this.win = new BrowserWindow({ show: false, skipTaskbar: true, width: 200, height: 100, webPreferences: { preload: path.join(__dirname, 'airsound-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } }); open.add(this); this.win.loadURL('app://ui/airsound.html');
    this.feed = (a) => { if (this.ready && this.cb && !this.win.isDestroyed()) this.win.webContents.send('airsound', a.time / 48000, a.data); }; viewer.on('audio', this.feed); this.viewer = viewer;
  }
  // airplay.js meldet sich hier an: cb(pcm, Medienzeit in s)
  source() { return (cb) => { this.cb = cb; }; }
  close() { open.delete(this); this.viewer.off('audio', this.feed); if (!this.win.isDestroyed()) this.win.destroy(); }
}
module.exports = { AirSound };
