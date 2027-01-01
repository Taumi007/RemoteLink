'use strict';
// Aufnahme auf diesem Gerät: Bildschirm, PC-Ton und Mikrofon in einer MOV-Datei mit getrennten Spuren,
// die Webcam in einer zweiten. Immer nur eine Aufnahme zugleich.
const { spawn } = require('child_process'); const { app, BrowserWindow, desktopCapturer, ipcMain, screen, session, powerSaveBlocker } = require('electron'); const fs = require('fs'); const fsp = fs.promises; const os = require('os'); const path = require('path');
const { Mov, repair } = require('./mov'); const { safeName } = require('./transfer'); const isWin = process.platform === 'win32'; const isMac = process.platform === 'darwin';
// Der Hinweis soll am Monitor stehen, aber nicht in der Aufnahme. Das können Windows ab 10 2004 und macOS bis 14.
const hides = isWin ? Number(os.release().split('.')[2]) >= 19041 : isMac && Number(os.release().split('.')[0]) < 24;
const MIN_FREE = 3e9; let cur = null; let ses = null; let o = { bg: () => '#16181c', changed: () => {} };
const dir = () => path.join(process.env.REMOTELINK_RECDIR || app.getPath('videos'), 'RemoteLink');
const free = async () => { try { const s = await fsp.statfs(dir()); return s.bavail * s.bsize; } catch { return Infinity; } };

function ownSession() {
  if (ses) return ses; ses = session.fromPartition('mitschnitt'); require('./ui').serve(ses); const ok = ['media', 'display-capture']; ses.setPermissionRequestHandler((_, p, cb) => cb(ok.includes(p))); ses.setPermissionCheckHandler((_, p) => ok.includes(p));
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    try {
      const d = screen.getAllDisplays().find((x) => String(x.id) === cur.opts.display) || screen.getPrimaryDisplay(); const list = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }); const s = list.find((x) => x.display_id === String(d.id)) || list[0]; if (!app.isPackaged) console.log('Quelle', s && s.id, list.length, req.audioRequested);
      cb({ video: s, ...(req.audioRequested ? { audio: 'loopback' } : {}) });
    } catch { cb({}); }
  });
  return ses;
}
// Unter Windows liefert das Server-Programm der App den Spielton, und zwar ohne RemoteLink selbst. Sonst wäre
// die Stimme des anderen mit drauf. Electron kann das zwar laut Beschreibung auch, es wirkt aber nicht.
function gameSound(c) {
  return new Promise((res) => {
    let p; try { p = spawn(process.env.REMOTELINK_SPIELTON || require('./share').exe(), ['spielton', String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); } catch { res(false); return; } c.sound = p; const t = setTimeout(() => { p.kill(); res(false); }, 7000); let rest = Buffer.alloc(0);
    p.stdout.on('data', (d) => { clearTimeout(t); res(true); rest = rest.length ? Buffer.concat([rest, d]) : d; const n = rest.length & ~3; if (n && c.win && !c.win.isDestroyed()) c.win.webContents.send('capture-cmd', { pcm: rest.subarray(0, n) }); rest = Buffer.from(rest.subarray(n)); }); p.stdin.on('error', () => {});
    const gone = () => { clearTimeout(t); res(false); if (c.state === 'läuft' && !c.mute) { c.mute = true; c.notes.push('Der Spielton brach während der Aufnahme ab.'); } }; p.on('error', gone); p.on('exit', gone);
  });
}
const quiet = (c) => { if (c.sound) { c.mute = true; c.sound.stdin.end(); const p = c.sound; setTimeout(() => p.kill(), 1500).unref(); c.sound = null; } };
// Aufnahme vorbereiten: Alles ist offen und wartet nur noch auf den gemeinsamen Zeitpunkt
async function prepare(opts) {
  if (cur) throw new Error('Auf diesem Gerät läuft schon eine Aufnahme.'); await fsp.mkdir(dir(), { recursive: true }); if (await free() < MIN_FREE * 2) throw new Error('Auf dem Laufwerk mit dem Ordner „Videos“ sind keine 6 GB mehr frei.');
  if (isMac) { const sp = require('electron').systemPreferences; for (const [k, t] of [['mic', 'microphone'], ['cam', 'camera']]) if (opts[k]) await sp.askForMediaAccess(t).catch(() => false); if (opts.screen && sp.getMediaAccessStatus('screen') === 'denied') throw new Error('RemoteLink darf den Bildschirm dieses Macs nicht aufnehmen. Erlaube es in den Systemeinstellungen unter „Datenschutz & Sicherheit“, „Bildschirmaufnahme“.'); }
  const t = new Date(); const z = (n) => String(n).padStart(2, '0'); const base = safeName(`${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())} ${z(t.getHours())}-${z(t.getMinutes())}-${z(t.getSeconds())} ${os.hostname()}`);
  const c = { opts, base, files: {}, tracks: new Map(), notes: [], info: {}, state: 'vorbereiten', q: Promise.resolve() }; cur = c; c.ready = new Promise((a, b) => { c.ok = a; c.bad = b; }); c.done = new Promise((a) => { c.end = a; }); c.ready.catch(() => {});
  if (opts.sound && (isWin || process.env.REMOTELINK_SPIELTON)) { c.fed = await gameSound(c); if (cur !== c) throw new Error('Abgebrochen'); if (!c.fed) c.notes.push('Stimmen aus RemoteLink sind mit im Spielton. Getrennt geht es erst ab Windows 10 Version 2004.'); }
  c.win = new BrowserWindow({ show: false, skipTaskbar: true, width: 300, height: 200, webPreferences: { preload: path.join(__dirname, 'capture-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, session: ownSession() } });
  if (!app.isPackaged) c.win.webContents.on('console-message', (e) => console.log('[Mitschnitt]', e.message)); c.win.webContents.on('render-process-gone', () => broken(c, 'Die Aufnahme ist abgestürzt.')); const slow = setTimeout(() => broken(c, `Die Aufnahme kommt nicht in Gang${c.step ? ` (${c.step})` : ''}.`), 45000); c.win.loadURL('app://ui/recorder.html');
  try { await c.ready; } finally { clearTimeout(slow); } return { notes: c.notes, info: c.info };
}
function begin(at) { const c = cur; if (!c || c.state !== 'vorbereiten') throw new Error('Die Aufnahme ist nicht bereit.'); c.state = 'läuft'; c.since = at; c.win.webContents.send('capture-cmd', { at }); c.awake = powerSaveBlocker.start('prevent-display-sleep'); c.check = setInterval(async () => { if (await free() < MIN_FREE) { c.notes.push('Die Aufnahme endete, weil das Laufwerk fast voll ist.'); stop(); } }, 10000); badge(true); o.changed(status()); }
// Bei Abbruch vor dem Start bleibt nichts zurück
async function stop() {
  const c = cur; if (!c) return null; if (c.state === 'vorbereiten') { await drop(c); return null; } if (c.state === 'läuft') { c.state = 'fertigstellen'; badge(false); o.changed(status()); if (!c.win.isDestroyed()) c.win.webContents.send('capture-cmd', { stop: true }); c.late = setTimeout(() => finish(c), 8000); } return c.done;
}
async function finish(c) {
  if (c.over) return; c.over = true; quiet(c); clearTimeout(c.late); clearInterval(c.check); if (c.awake !== undefined) powerSaveBlocker.stop(c.awake); if (!c.win.isDestroyed()) c.win.destroy(); const files = []; await c.q;
  for (const f of Object.values(c.files)) { try { const size = await f.close(); files.push({ path: f.file, name: path.basename(f.file), size }); } catch (e) { c.notes.push(`„${path.basename(f.file)}“ ist nicht vollständig: ${e.message}`); } }
  if (c.skipped > c.opts.fps) c.notes.push(`${c.skipped} Bilder fehlen, weil dieses Gerät nicht mitkam. Weniger Bilder pro Sekunde helfen.`); cur = null; badge(false); const r = { files, notes: c.notes, dir: dir(), info: c.info, peak: c.peak }; c.end(r); o.changed(status(), r);
}
async function drop(c) { c.over = true; quiet(c); if (c.win && !c.win.isDestroyed()) c.win.destroy(); await c.q; for (const f of Object.values(c.files)) { await f.close().catch(() => {}); await fsp.rm(f.file, { force: true }); await fsp.rm(`${f.file}.teil`, { force: true }); } if (cur === c) cur = null; c.bad(new Error(c.why || 'Abgebrochen')); o.changed(status()); }
function broken(c, why) { if (c !== cur || c.over) return; c.why = why; if (c.state === 'vorbereiten') drop(c); else { c.notes.push(why); badge(false); finish(c); } }

const mine = (e) => cur && cur.win && !cur.win.isDestroyed() && e.sender === cur.win.webContents;
ipcMain.handle('record-ready', (e) => mine(e) && { ...cur.opts, fed: !!cur.fed, tone: !app.isPackaged && process.env.REMOTELINK_TEST_TONE === '1' });
ipcMain.on('record-data', (e, type, id, data, n, key) => {
  if (!mine(e)) return; const c = cur; const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (type === 'info') {
    const m = JSON.parse(b.toString()); if (m.error) broken(c, m.error); if (m.step) c.step = m.step; if (m.note) c.notes.push(m.note); if (m.video) c.info[m.video.name] = m.video; if (m.ready) c.ok(); if (m.lost && c.state === 'läuft') { c.notes.push('Der Bildschirm war plötzlich weg, darum endete die Aufnahme.'); stop(); } if (m.done) { c.skipped = m.skipped; c.peak = m.peak; finish(c); } return;
  }
  // In der Reihenfolge des Eintreffens schreiben; die Datei entsteht mit der ersten Spur
  c.q = c.q.then(async () => {
    if (type === 'track') { const { file, ...d } = JSON.parse(b.toString()); if (!c.files[file]) c.files[file] = await Mov.create(path.join(dir(), `${c.base}${file === 'cam' ? ' Webcam' : ''}.mov`)); c.tracks.set(id, { f: c.files[file], i: c.files[file].track(d) }); return; }
    const t = c.tracks.get(id); if (!t) return; if (t.f.err || t.f.waiting > 800e6) { broken(c, t.f.err ? `Schreiben nicht möglich: ${t.f.err.message}` : 'Das Laufwerk ist zu langsam für die Aufnahme.'); return; } t.f.add(t.i, b, { n, key });
  }).catch((x) => broken(c, x.message));
});

// --- Hinweis „Aufnahme läuft“ am Monitor ---
let tag = null; function badge(on) {
  if (tag && !tag.isDestroyed()) tag.destroy(); tag = null; if (!on || (!hides && process.env.REMOTELINK_TEST_TAG !== '1')) return; const d = screen.getAllDisplays().find((x) => String(x.id) === cur.opts.display) || screen.getPrimaryDisplay(); const a = d.workArea;
  tag = new BrowserWindow({ x: a.x + a.width - 232, y: a.y + 12, width: 220, height: 40, show: false, frame: false, resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: 'RemoteLink: Aufnahme', backgroundColor: o.bg(), webPreferences: o.webPreferences }); tag.setAlwaysOnTop(true, 'screen-saver'); tag.setContentProtection(true); const w = tag; w.once('ready-to-show', () => { if (!w.isDestroyed()) w.showInactive(); }); w.loadURL('app://ui/rectag.html');
}
const status = () => ({ state: cur ? cur.state : '', since: cur && cur.since, shown: hides || process.env.REMOTELINK_TEST_TAG === '1' });
const displays = () => screen.getAllDisplays().map((d, i) => ({ id: String(d.id), name: `${d.label || `Monitor ${i + 1}`} (${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)})`, main: d.id === screen.getPrimaryDisplay().id }));
// Reste eines Absturzes fertigstellen
async function rescue() { for (const n of await fsp.readdir(dir()).catch(() => [])) if (n.endsWith('.mov.teil')) await repair(path.join(dir(), n.slice(0, -5))).then(() => console.log('Aufnahme gerettet:', n), () => {}); }
const ended = () => (cur ? cur.done : Promise.resolve({ files: [], notes: [], dir: dir() }));
module.exports = { ended, start: (x) => { o = x; rescue().catch(() => {}); }, prepare, displays, begin, stop, status, dir, active: () => !!cur, isTag: (wc) => !!tag && !tag.isDestroyed() && tag.webContents === wc };
