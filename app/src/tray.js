'use strict';
// Symbol im Infobereich mit kleinem Fenster zum schnellen Zeigen auf einem Fernseher.
const { app, BrowserWindow, Menu, Tray, nativeImage, screen } = require('electron'); const path = require('path');
let tray = null; let mini = null; let hiddenAt = 0; let guests = []; let onEnd = null; let onRec = null;
function toggle(opts) {
  if (mini && !mini.isDestroyed()) { if (mini.isVisible()) { mini.hide(); return; } if (Date.now() - hiddenAt < 250) return; mini.webContents.send('home', 'refresh'); place(); mini.show(); mini.focus(); return; }
  mini = new BrowserWindow({ width: 360, height: 460, show: false, frame: false, resizable: false, maximizable: false, minimizable: false, skipTaskbar: true, alwaysOnTop: true, title: 'RemoteLink', backgroundColor: opts.bg(), icon: opts.icon, webPreferences: opts.webPreferences });
  mini.on('blur', () => { if (mini && !mini.isDestroyed() && !mini.webContents.isDevToolsOpened()) { hiddenAt = Date.now(); mini.hide(); } }); mini.on('closed', () => { mini = null; });
  mini.once('ready-to-show', () => { place(); mini.show(); mini.focus(); }); mini.loadURL('app://ui/mini.html');
}
// Neben das Symbol, aber immer ganz auf den Bildschirm
function place() {
  const t = tray && tray.getBounds(); const p = t && t.width ? { x: t.x + t.width / 2, y: t.y + t.height / 2 } : screen.getCursorScreenPoint(); const a = screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) }).workArea; const [w, h] = mini.getSize();
  const x = Math.min(Math.max(a.x + 8, p.x - w / 2), a.x + a.width - w - 8); const y = p.y > a.y + a.height / 2 ? a.y + a.height - h - 8 : a.y + 8; mini.setPosition(Math.round(x), Math.round(y));
}
function start(opts) {
  if (tray) return; const img = nativeImage.createFromPath(opts.icon).resize({ width: process.platform === 'darwin' ? 18 : 32, height: process.platform === 'darwin' ? 18 : 32 });
  tray = new Tray(img); tray.setToolTip('RemoteLink');
  const menu = () => Menu.buildFromTemplate([...(onRec ? [{ label: 'Aufnahme beenden', click: onRec }] : []), ...guests.map((v) => ({ label: `${v.name || v.host} trennen`, click: () => onEnd(v.id) })), ...(guests.length || onRec ? [{ type: 'separator' }] : []), ...(opts.tv() ? [{ label: 'Auf Fernseher zeigen …', click: () => toggle(opts) }] : []), { label: 'RemoteLink öffnen', click: opts.open }, { type: 'separator' }, { label: 'Beenden', click: () => app.quit() }]);
  tray.on('click', () => (opts.tv() ? toggle(opts) : opts.open())); tray.on('double-click', opts.open); tray.on('right-click', () => tray.popUpContextMenu(menu())); if (process.platform === 'linux') tray.setContextMenu(menu());
}
// Wer ist gerade mit diesem PC verbunden?
function people(list, end) { guests = list; onEnd = end; if (tray) tray.setToolTip(list.length ? `RemoteLink: verbunden mit ${list.map((v) => v.name || v.host).join(', ')}`.slice(0, 120) : 'RemoteLink'); }
const recording = (stop) => { onRec = stop; };
function stop() { if (mini && !mini.isDestroyed()) mini.destroy(); if (tray) tray.destroy(); tray = null; mini = null; }
module.exports = { start, stop, people, recording, toggle, active: () => !!tray, isMini: (wc) => !!mini && !mini.isDestroyed() && mini.webContents === wc, hide: () => { if (mini && !mini.isDestroyed()) mini.hide(); } };
