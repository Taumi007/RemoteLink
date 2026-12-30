'use strict';
// Videoquelle für Fernseher. Der Server auf diesem PC sagt, welcher Monitor gebraucht wird; je
// Übertragung nimmt ein unsichtbares Fenster auf. Der Rest (Verteilen, Tickets) liegt beim Server.
const { app, BrowserWindow, desktopCapturer, ipcMain, powerMonitor, screen, session } = require('electron'); const path = require('path');
const A = require('./link'); const store = require('./store');
const FAILED = 4; const PAUSE = 5; const RESUME = 6; const isWin = process.platform === 'win32';
const streams = new Map(); // Nummer -> Fenster
let link = null; let connecting = null; let ses = null; let quitT; let locked = false;
const frame = (type, id, flags, data = Buffer.alloc(0)) => { if (link && !link.sock.destroyed) link.f.write(Buffer.concat([Buffer.from([type, id, flags]), data])); };
const find = (wc) => [...streams.values()].find((s) => !s.win.isDestroyed() && s.win.webContents === wc);

// Monitor des Servers (echte Bildpunkte) dem passenden Aufnahmegerät zuordnen
async function sourceFor(m) {
  const list = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }); if (list.length === 1) return list[0];
  const px = (d) => (isWin ? screen.dipToScreenRect(null, d.bounds) : d.bounds); const off = (d) => { const r = px(d); return Math.abs(r.x - m.x) + Math.abs(r.y - m.y); };
  const d = m && screen.getAllDisplays().sort((a, b) => off(a) - off(b))[0]; const s = d && off(d) < 10 && list.find((x) => x.display_id === String(d.id)); if (!s) throw new Error('Monitor nicht gefunden'); return s;
}
function captureSession() {
  if (ses) return ses; ses = session.fromPartition('aufnahme'); require('./ui').serve(ses);
  ses.setPermissionRequestHandler((_, p, cb) => cb(['media', 'display-capture'].includes(p))); ses.setPermissionCheckHandler((_, p) => ['media', 'display-capture'].includes(p));
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    try { const s = streams.get(Number(new URL(req.frame.url).searchParams.get('n'))); const audio = req.audioRequested && isWin ? { audio: s.opts.audio === 2 || s.opts.speaker ? 'loopbackWithMute' : 'loopback' } : {}; cb({ video: s.source, ...audio }); } catch { cb({}); }
  });
  return ses;
}
async function start(id, monitor, opts) {
  stop(id); const s = { id, opts, win: null }; const webPreferences = { preload: path.join(__dirname, 'capture-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, session: captureSession() };
  try { s.source = await sourceFor(monitor); } catch (e) { frame(FAILED, id, 0, Buffer.from(e.message)); return; }
  if (!link) return; s.win = new BrowserWindow({ show: false, skipTaskbar: true, width: 300, height: 200, webPreferences }); streams.set(id, s); clearTimeout(quitT);
  if (!app.isPackaged) s.win.webContents.on('console-message', (e) => console.log('[Aufnahme]', e.message));
  s.win.webContents.on('render-process-gone', () => { frame(FAILED, id, 0, Buffer.from('Aufnahme abgestürzt')); stop(id); }); s.win.loadURL(`app://ui/castsource.html?n=${id}`);
}
function stop(id) { const s = streams.get(id); if (!s) return; streams.delete(id); if (s.win && !s.win.isDestroyed()) s.win.destroy(); idle(); }
function stopAll() { for (const id of [...streams.keys()]) stop(id); }

ipcMain.handle('capture-ready', (e) => { const s = find(e.sender); return s && { ...s.opts, tone: !app.isPackaged && process.env.REMOTELINK_TEST_TONE === '1' }; });
ipcMain.on('capture-data', (e, type, flags, data) => { const s = find(e.sender); if (s) frame(type, s.id, flags, Buffer.from(data.buffer, data.byteOffset, data.byteLength)); });

function ensure() {
  if (link && !link.sock.destroyed) return Promise.resolve();
  if (!connecting) connecting = (async () => {
    const r = await A.openLocal(store.settings().serverPort, 'cast-source'); link = r; r.sock.setTimeout(0); if (locked) frame(PAUSE, 0, 0);
    (async () => { for (;;) { const m = await r.f.json(); if (m.cmd === 'start') start(m.stream, m.monitor, m.opts); else if (m.cmd === 'stop') stop(m.stream); else { const s = streams.get(m.stream); if (s && s.win) s.win.webContents.send('capture-cmd', m.cmd); } } })()
      .catch(() => {}).finally(() => { r.sock.destroy(); if (link === r) { link = null; stopAll(); } });
  })().finally(() => { connecting = null; });
  return connecting;
}
// Vom Dienst nur für die Aufnahme gestartet: ohne Fenster nach einer Weile wieder beenden
function idle() { clearTimeout(quitT); if (process.platform !== 'darwin') quitT = setTimeout(() => { if (!streams.size && !BrowserWindow.getAllWindows().length) app.quit(); }, 45000); }
function init() {
  const lock = (v) => () => { locked = v; frame(v ? PAUSE : RESUME, 0, 0); if (v) stopAll(); };
  powerMonitor.on('lock-screen', lock(true)); powerMonitor.on('unlock-screen', lock(false));
}
module.exports = { ensure, idle, init, active: () => streams.size > 0 };
