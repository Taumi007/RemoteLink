'use strict';
const { clock } = require('./clock'); const { app, BrowserWindow, Menu, ipcMain, protocol, nativeTheme, dialog, shell, session, clipboard, powerMonitor } = require('electron');
const path = require('path'); const fs = require('fs');
const isMac = process.platform === 'darwin';
if (process.env.REMOTELINK_DATA) app.setPath('userData', process.env.REMOTELINK_DATA); // nur für Tests

const store = require('./store'); const A = require('./link'); const net = require('./net'); const share = require('./share'); const updater = require('./updater'); const cast = require('./cast'); const source = require('./castsource'); const macbild = require('./macbild'); const macswap = require('./macswap'); const ui = require('./ui'); const features = require('./features'); const P = require('./profiles'); const crypto = require('crypto'); const tray = require('./tray'); const panel = require('./panel'); const record = require('./record');
const invite = require('./invite'); const follow = require('./follow'); const { Session, sshTarget } = require('./session'); const { Ssh } = require('./ssh');

// Keine Hintergrundverbindungen ins Internet (Wörterbücher, Komponenten-Updates)
for (const f of ['disable-component-update', 'disable-background-networking', 'no-pings']) app.commandLine.appendSwitch(f);
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

// Unerwartete Fehler protokollieren statt die App mit einem Dialog zu blockieren
const logErr = (e) => { try { console.error(e); fs.appendFileSync(path.join(app.getPath('userData'), 'fehler.log'), `${new Date().toISOString()} ${(e && e.stack) || e}\n`); } catch { /* egal */ } };
process.on('uncaughtException', logErr); process.on('unhandledRejection', logErr);

let home = null; const sessions = new Map(); const winInfo = new Map(); // webContents.id -> {session, monitor}
const bg = () => (nativeTheme.shouldUseDarkColors ? '#16181c' : '#f5f5f3');
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' };
const icon = path.join(__dirname, '..', 'build', 'icon.png');

function showHome() {
  if (home) { if (home.isMinimized()) home.restore(); home.show(); home.focus(); return; }
  home = new BrowserWindow({ width: 980, height: 700, minWidth: 720, minHeight: 520, title: 'RemoteLink', backgroundColor: bg(), icon, show: false, webPreferences });
  startTray(); home.once('ready-to-show', () => home.show()); home.on('closed', () => { home = null; });
  home.loadURL('app://ui/home.html');
}

function openWindow(s, monitor) {
  const b = s.conn.bounds || {};
  const w = new BrowserWindow({ width: b.width || 1280, height: b.height || 820, minWidth: 560, minHeight: 360, title: s.conn.name || s.conn.host, backgroundColor: bg(), icon, webPreferences });
  winInfo.set(w.webContents.id, { session: s, monitor }); const id = w.webContents.id; w.on('closed', () => winInfo.delete(id));
  w.on('resized', () => { if (!w.isFullScreen() && !w.isMaximized() && !w.isSimpleFullScreen?.()) { const { width, height } = w.getBounds(); store.patch(s.conn.id, { bounds: { width, height } }); } });
  s.attach(w); s.screen = () => screenOf([...s.windows].find((x) => !x.isDestroyed()) || w); w.webContents.setIgnoreMenuShortcuts(true);
  w.webContents.on('before-input-event', (e, i) => {
    // Strg+Alt+Enter schaltet das Vollbild um; alles andere geht an das Zielgerät
    if (i.type === 'keyDown' && i.key === 'Enter' && i.alt && (i.control || i.meta)) { e.preventDefault(); w.webContents.send('session', 'toggle-fullscreen'); }
  });
  // Maustreiber am Mac melden „Zurück“ und „Vor“ oft als Wischgeste
  w.on('swipe', (_, dir) => w.webContents.send('session', 'swipe', dir));
  for (const on of [true, false]) w.on(on ? 'enter-full-screen' : 'leave-full-screen', () => w.webContents.send('session', 'win-full', on));
  w.on('close', () => require('./full').release(w)); w.on('page-title-updated', (e) => e.preventDefault());
  w.loadURL('app://ui/session.html');
}

async function connect(id, password, ask = false) {
  const c = store.get(id); if (!c) throw new Error('Verbindung nicht gefunden.');
  const old = [...sessions.values()].find((s) => s.conn.id === id && s.windows.size);
  if (old) { const w = [...old.windows][0]; if (w.isMinimized()) w.restore(); w.focus(); return { ok: true }; }
  const pw = password !== undefined ? password : store.password(id);
  if (!ask && !pw && c.type !== 'vnc') return { needPassword: true };
  const s = new Session(c, pw, (x) => { sessions.delete(x.id); if (home) home.webContents.send('home', 'refresh'); }, ask && c.type === 'windows'); s.onMoved = () => { if (home) home.webContents.send('home', 'refresh'); }; sessions.set(s.id, s);
  store.patch(id, { lastUsed: Date.now() }); openWindow(s, c.monitor || ''); return { ok: true };
}

// Sitzung mit einem Gerät, das nicht gespeichert wird: gefundener PC (mit Rückfrage dort) oder Einladung
function openGuest({ name, host, port }, token = null) {
  const id = `gast:${host}:${port}`; const old = [...sessions.values()].find((s) => s.conn.id === id); if (old) old.close();
  // Zwischenablage erst auf Wunsch teilen: Hinter einem Link kann ein fremdes Gerät stecken
  const s = new Session({ id, type: 'windows', name, host, port, ...(token ? { clipboard: false } : {}) }, '', (x) => { for (const w of [...x.windows]) if (!w.isDestroyed()) w.destroy(); sessions.delete(x.id); }, true, token); sessions.set(s.id, s); openWindow(s, '');
}
let joining = false;
async function join(text) {
  if (joining) return; joining = true;
  try {
    const i = invite.parse(text); const box = (o) => (home && home.isVisible() ? dialog.showMessageBox(home, o) : dialog.showMessageBox(o));
    const r = await box({ type: 'question', title: 'Einladung', message: `Einladung von „${i.name}“ annehmen?`, detail: `RemoteLink öffnet den Bildschirm dieses PCs (${i.hosts[0]})${i.view ? ' zum Ansehen' : ''}. Nimm nur Einladungen an, die du erwartest.`, buttons: ['Verbinden', 'Abbrechen'], defaultId: 0, cancelId: 1, noLink: true }); if (r.response !== 0) return;
    openGuest({ name: i.name, host: await invite.reach(i), port: i.port }, i.token);
  } finally { joining = false; }
}
const linkIn = (argv) => argv.find((a) => a.startsWith(invite.PREFIX)) || invite.helpArg(argv);
const joinArgs = (argv) => { const l = linkIn(argv); return (typeof l === 'string' ? join(l) : Promise.resolve().then(() => openGuest(l))).catch((e) => dialog.showMessageBox({ type: 'warning', title: 'Einladung', message: e.message, noLink: true })); };
app.on('open-url', (e, url) => { e.preventDefault(); app.whenReady().then(() => joinArgs([url])); });

// Ältere Versionen kannten nur „automatisch suchen“ an oder aus
const updateMode = () => store.settings().updates || (store.settings().autoUpdate === false ? 'off' : 'notify');
const view = () => ({ ...store.settings(), features: features.get(), updates: updateMode(), stay: store.settings().stay !== false, autostart: !!store.settings().autostart });
function startTray() { if (features.on('tray') && view().stay) { try { tray.start({ bg, icon, webPreferences, open: showHome, tv: () => features.on('tv') }); } catch (e) { logErr(e); } } else tray.stop(); }
const PROBE = !!process.env.REMOTELINK_PROBE; // Probestart beim Bauen: nichts am System eintragen
function applyAutostart() { if (app.isPackaged && !PROBE && process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: view().autostart && features.on('tray'), args: ['--tray'] }); }

// --- Schnittstelle zur Oberfläche; Fehler kommen als {error} zurück ---
const isHome = (e) => home && e.sender === home.webContents;
const handle = (ch, guard, fn) => ipcMain.handle(ch, async (e, ...a) => {
  try { if (!e.senderFrame || !e.senderFrame.url.startsWith('app://ui/')) throw new Error('Nicht erlaubt'); const ctx = guard(e); if (!ctx) throw new Error('Nicht erlaubt'); return { value: await fn(ctx, ...a) }; } catch (x) { return { error: x.message || String(x) }; }
});
const T = (ch, fn) => handle(ch, (e) => isHome(e) || tray.isMini(e.sender), (_, ...a) => fn(...a)); // auch für das kleine Fenster im Infobereich
const H = (ch, fn) => handle(ch, isHome, (_, ...a) => fn(...a));
const G = (ch, fn) => handle(ch, (e) => isHome(e) || panel.isPanel(e.sender), (_, ...a) => fn(...a)); // Fenster am gesteuerten PC
const S = (ch, fn) => handle(ch, (e) => { const i = winInfo.get(e.sender.id); return i && { ...i, info: i, win: BrowserWindow.fromWebContents(e.sender) }; }, fn);

H('list', () => ({ connections: store.list(), active: [...sessions.values()].map((s) => s.conn.id), settings: view(), canEncrypt: store.canEncrypt(), platform: process.platform, version: app.getVersion(), profiles: { list: P.all(store.settings()), std: P.standard(store.settings()) } }));
H('save', (c) => {
  const host = String(c.host || '').trim(); if (!host || /[\s/\\]/.test(host)) throw new Error('Bitte einen Namen oder eine IP-Adresse eintragen.');
  if (!['windows', 'mac', 'vnc'].includes(c.type)) throw new Error('Unbekannte Art.');
  for (const k of ['port', 'sshPort']) if (c[k] && !(Number(c[k]) > 0 && Number(c[k]) < 65536)) throw new Error('Der Port ist ungültig.');
  if (c.type === 'mac' && !c.user) throw new Error('Beim Mac wird der Benutzername gebraucht.');
  return store.put({ ...c, host });
});
H('remove', async (id) => {
  const c = store.get(id); const r = await dialog.showMessageBox(home, { type: 'question', message: `Verbindung „${c.name || c.host}“ löschen?`, buttons: ['Löschen', 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true });
  if (r.response === 0) store.remove(id);
});
H('connect', (id, pw, ask) => connect(id, pw, ask === true));
H('discover', async () => { const found = await net.discover(); follow.refresh(found).then((m) => { if (m.length && home) home.webContents.send('home', 'moved', m); }).catch(logErr); return found; });
H('ask-found', (d) => openGuest({ name: String(d.name), host: String(d.host), port: Number(d.port) || 5980 })); H('offer', (d) => invite.offer({ host: String(d.host), port: Number(d.port) || 5980 }));
H('invite', async (o) => { const { link, view } = await invite.create(o); const t = `Einladung zu „${require('os').hostname()}“ ${view ? '(nur ansehen)' : '(fernsteuern)'}\n${link}\n\nLink öffnen oder in RemoteLink unter „Einladung annehmen“ einfügen. Gilt einmal, nur im gleichen Netz oder über VPN.`; clipboard.writeText(t); return link; });
H('invite-status', () => invite.status()); H('invite-revoke', () => invite.revoke()); H('join', (t) => join(t));
H('diagnose', (c) => { const pw = c.password !== undefined ? c.password : store.password(c.id); return net.diagnose(c, pw, async () => { (await Ssh.connect(sshTarget(c, pw))).close(); }); });
H('reachable', async (id) => {
  const c = store.get(id); if (!c) return { on: false }; if (c.type === 'windows') { const h = await A.peek(c.host, net.portOf(c), 2500).catch(() => null); if (h) return { on: true, version: h.version, old: updater.newer(app.getVersion(), h.version) }; }
  return net.tcp(c.host, net.portOf(c), 2500).then((s) => { s.destroy(); return { on: true }; }, () => ({ on: false }));
});
// Anderen PC auffordern, sich zu aktualisieren, und warten, bis die neue Fassung antwortet
H('remote-update', async (id) => {
  const c = store.get(id); const password = store.password(id); if (!c || c.type !== 'windows') throw new Error('Das geht nur bei Windows-PCs mit RemoteLink.'); if (!password) throw new Error('Dafür muss das Passwort gespeichert sein.');
  const at = { host: c.host, port: net.portOf(c), password, fp: c.fp }; const n = c.name || c.host; const was = (await A.peek(at.host, at.port, 4000).catch(() => { throw new Error(`„${n}“ ist nicht erreichbar.`); })).version; let want = null;
  const r = await A.open(at, 'remote-update', { beta: !!store.settings().beta }).catch((e) => { throw new Error(net.explain(e, c)); });
  if (r.info.remoteUpdate) { r.sock.setTimeout(300000, () => r.sock.destroy()); const m = await r.f.json(1 << 16).catch(() => { throw new Error('Die Verbindung ist beim Update abgerissen. Bitte gleich noch einmal nachsehen.'); }).finally(() => r.sock.destroy()); if (!m.ok) throw new Error(m.error); if (m.state === 'current') return { version: was, current: true }; want = m.version; } else {
    r.sock.destroy(); if (!r.info.mini) throw new Error(`Auf „${n}“ läuft noch Version ${was}. Das Update von hier aus geht erst ab 1.12, einmal muss es dort noch direkt gemacht werden.`); const k = await A.Control.connect(at); k.send({ op: 'update' }); await new Promise((x) => setTimeout(x, 15000)); k.close();
  }
  for (const end = Date.now() + 180000; Date.now() < end;) { await new Promise((x) => setTimeout(x, 2500)); const h = await A.peek(at.host, at.port, 2500).catch(() => null); if (h && h.version !== was && (!want || h.version === want)) return { version: h.version }; }
  throw new Error(`„${n}“ hat das Update begonnen, meldet sich aber noch mit Version ${was}.`);
});
H('wake', async (id) => { const c = store.get(id); if (!c.macs || !c.macs.length) throw new Error('Dafür muss einmal eine Verbindung zu diesem PC bestanden haben.'); await net.wake(c.macs); });
H('settings', (p) => { if (['dark', 'light', 'system'].includes(p.theme)) { store.setSettings({ theme: p.theme }); nativeTheme.themeSource = p.theme; } if (['auto', 'notify', 'off'].includes(p.updates)) store.setSettings({ updates: p.updates });
  for (const k of ['autostart', 'stay', 'beta']) if (typeof p[k] === 'boolean') store.setSettings({ [k]: p[k] }); if ('autostart' in p) { applyAutostart(); features.remember(); } if ('stay' in p) startTray(); return view(); });
H('features', (p) => { features.set(p); if (features.on('tray')) startTray(); else tray.stop(); applyAutostart(); return view(); });
H('share-logins', share.logins); H('share-pane', (k) => share.pane(String(k))); H('share-status', share.status); H('share-install', share.install); H('share-configure', share.configure); H('share-update', share.update);
H('share-uninstall', async () => { const r = await dialog.showMessageBox(home, { type: 'question', message: 'Freigabe von diesem PC entfernen?', detail: 'Danach kann niemand mehr auf diesen PC zugreifen, bis du sie wieder einrichtest.', buttons: ['Entfernen', 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true }); if (r.response === 0) await share.uninstall(); });
H('update-state', () => updater.get()); H('update-check', () => updater.check()); H('update-install', () => updater.install());
H('update-restart', async () => {
  if (sessions.size) { const r = await dialog.showMessageBox(home, { type: 'question', message: 'Offene Verbindungen werden getrennt.', detail: 'RemoteLink startet nach dem Update neu.', buttons: ['Jetzt installieren', 'Später'], defaultId: 0, cancelId: 1, noLink: true }); if (r.response !== 0) return; }
  updater.restart();
});
T('tv-state', () => cast.state()); H('tv-configure', (c) => cast.configure(c)); H('tv-forget', () => cast.forget()); T('tv-displays', () => cast.displays()); T('tv-monitors', () => cast.monitors());
T('tv-start', async ({ displays, monitor }) => { await source.ensure().catch(() => {}); return cast.start({ displays, monitor, title: require('os').hostname() }); }); T('tv-status', () => cast.status()); T('tv-options', (o) => cast.options(o)); T('tv-stop', (id) => cast.stop(id));
T('open-home', () => { tray.hide(); showHome(); });
H('tv-link', async ({ monitor }) => { await source.ensure().catch(() => {}); clipboard.writeText(await cast.link({ monitor })); }); H('tv-links-stop', () => cast.stopLinks());
T('tv-pin', (id, code) => cast.pin(String(id), code)); H('tv-log', () => { const t = cast.airLog(); if (!t) throw new Error('Es gibt noch kein Protokoll. Versuche zuerst, das Bild per AirPlay zu zeigen.'); clipboard.writeText(t); });
H('tv-add', (h) => cast.addDevice(h)); H('tv-remove', (id) => cast.removeDevice(id)); let closed = false; app.on('before-quit', (e) => { if (closed || !(cast.direct() || record.active())) return; e.preventDefault(); closed = true; Promise.race([Promise.all([cast.direct() && cast.closeAll(), record.active() && stopRec()]), new Promise((r) => setTimeout(r, 9000))]).catch(() => {}).finally(() => app.quit()); });
H('tv-miracast', () => { if (process.platform === 'win32') return shell.openExternal('ms-settings-connectabledevices:devicediscovery'); });
G('panel-init', () => panel.init()); G('panel-end', (id, min) => panel.end(id, min)); G('panel-unbar', (h) => panel.unbar(h)); G('panel-rights', (id, r) => panel.rights(id, r)); G('panel-chat', (id, t) => panel.chat(id, t)); G('panel-fold', (v) => panel.fold(v)); G('panel-hide', () => panel.hide());
G('panel-call', async (id, on) => { if (on) await micOk(); panel.call(id, on); }); ipcMain.on('panel-voice', (e, id, d, kind) => { if (panel.isPanel(e.sender)) panel.voice(id, d, kind); });
// Gemeinsam aufnehmen: am gesteuerten PC, in der Sitzung und am kleinen Hinweis
const stopRec = async () => { const d = [panel.duo, ...[...sessions.values()].map((s) => s.duoO)].find((x) => x && x.busy); if (d) await d.stop(); else await record.stop(); };
const P2 = (ch, fn) => handle(ch, (e) => panel.isPanel(e.sender) && e, fn); P2('panel-rec-ask', (_, id, p, d) => panel.ask(id, p, d)); P2('panel-rec-accept', (_, w, d) => panel.accept(w, d)); P2('panel-rec-cancel', () => panel.duo.quit()); P2('panel-rec-stop', () => panel.duo.stop()); P2('panel-rec-close', () => panel.duo.close()); P2('panel-rec-folder', () => shell.openPath(record.dir())); P2('panel-rec-displays', () => record.displays()); P2('panel-grow', (_, v) => panel.grow(v));
S('rec-ask', ({ session: s }, p, d) => s.duo.ask(p, d)); S('rec-accept', ({ session: s }, w, d) => s.duo.accept(w, d)); S('rec-cancel', ({ session: s }) => s.duo.quit()); S('rec-close', ({ session: s }) => s.duo.close()); S('rec-folder', () => shell.openPath(record.dir())); S('rec-displays', () => record.displays());
handle('rec-status', (e) => record.isTag(e.sender), () => record.status()); handle('rec-stop', (e) => record.isTag(e.sender) || winInfo.has(e.sender.id), () => stopRec());
// Die Kamera geht nur auf, wenn sie im Gespräch eingeschaltet wurde
const camOk = new Set(); const camera = async (wc) => { if (isMac && !await require('electron').systemPreferences.askForMediaAccess('camera').catch(() => false)) throw new Error('RemoteLink darf die Kamera nicht benutzen. Erlaube es in den Systemeinstellungen unter „Datenschutz & Sicherheit“.'); camOk.add(wc.id); setTimeout(() => camOk.delete(wc.id), 15000); };
P2('panel-cam', async (e) => { await panel.gate(); await camera(e.sender); }); S('cam', ({ win }) => camera(win.webContents)); handle('over-empty', (e) => panel.isOver(e.sender) && e.sender, (wc) => panel.drawn(wc));
// macOS fragt beim ersten Mal selbst nach; ohne Mikrofon kann man trotzdem zuhören
const micOk = async () => { if (isMac) await require('electron').systemPreferences.askForMediaAccess('microphone').catch(() => false); };
H('copy', (t) => clipboard.writeText(String(t)));

S('init', async ({ session: s, monitor }) => { const { pw, ...conn } = s.conn; return { profiles: { list: P.all(store.settings()), std: P.standard(store.settings()) }, conn, monitor, monitors: s.monitors, own: s.own, platform: process.platform, credentials: s.own ? null : { username: conn.user || '', password: s.password || '' }, hasFiles: features.on('files') && (s.own || !!conn.ssh), tv: features.on('tv'), ask: s.ask, privacy: s.privacy, together: s.together(), rec: s.duoO ? s.duoO.view() : null, vmon: s.vmonNow, input: s.input, pcKeys: store.settings().pcKeys !== false, pcSwap: store.settings().pcSwap ?? await macswap.swapped() }; });
S('trust-key', ({ session: s }) => { s.trust = true; }); S('plain-vnc', ({ session: s }) => { s.plain = true; }); S('new-password', ({ session: s }, pw) => s.changePassword(pw)); S('copy-text', (_, t) => clipboard.writeText(String(t))); S('password-later', ({ session: s }) => { const t = Date.now() + 7 * 864e5; s.conn.pwLater = t; store.patch(s.conn.id, { pwLater: t }); });
S('pc-swap', (_, on) => { store.setSettings({ pcSwap: !!on }); });
S('pc-keys', (_, on) => { store.setSettings({ pcKeys: !!on }); });
S('password', ({ session: s }, pw, remember) => { s.password = pw; if (remember) store.put({ id: s.conn.id, password: pw }); });
S('chan-open', ({ session: s, win }, id, monitor) => { s.openChan(win, id, monitor); });
S('video-open', ({ session: s, win }, id, w) => { const n = (v) => (Number.isFinite(v) ? v : 0); if (s.conn.type === 'mac' && s.conn.ssh) s.openVideo(win, String(id), { x: n(w.x), y: n(w.y), w: n(w.w), h: n(w.h), codecs: n(w.codecs) & 3, ...(w.kbit ? { kbit: n(w.kbit) } : {}) }); });
S('audio-open', ({ session: s, win }, id, o) => { if (s.own || (s.conn.type === 'mac' && s.conn.ssh)) s.openAudio(win, String(id), { mute: !!o.mute, low: !!o.low, auto: !!o.auto }); });
const gameWish = (w) => ({ codecs: w.codecs & 15, monitor: String(w.monitor || '').slice(0, 64), ...Object.fromEntries(['height', 'fps', 'kbit', 'quality'].map((k) => [k, Number.isFinite(w[k]) ? Math.round(w[k]) : 0])) });
S('link', ({ session: s }) => s.links()); S('now', () => clock()); S('full-off', ({ win }) => win.setFullScreen(false)); S('full-mac', ({ win }) => require('./full').toggle(win, (on) => win.webContents.send('session', 'win-full', on))); S('mouse-each', ({ win }, on) => { const M = require('./macmaus'); const w = win.webContents; const id = w.id; if (on && !w.rlMouse) { w.rlMouse = true; w.once('destroyed', () => M.each(id, false)); } return M.each(id, !!on, logErr); }); S('here-hz', ({ win }) => Number(process.env.REMOTELINK_TEST_HZ) || Math.round(require('electron').screen.getDisplayMatching(win.getBounds()).displayFrequency) || 0);
S('game-open', ({ session: s, win }, id, type, w) => { if (s.own) s.openGame(win, String(id), type === 'bench' ? 'bench' : 'game', gameWish(w)); });
S('pad-driver', async ({ session: s, win }) => {
  const r = await dialog.showMessageBox(win, { type: 'question', message: 'Controller-Treiber am anderen PC installieren?', detail: 'Damit Spiele dort deinen Controller sehen, braucht Windows einen virtuellen Controller. Den liefert der freie Treiber ViGEmBus 1.22.0 von Nefarius. Er ist signiert und verbreitet, wird aber nicht mehr weiterentwickelt.\n\nDer andere PC lädt ihn direkt von GitHub, prüft ihn und installiert ihn. Entfernen kannst du ihn dort in den Windows-Einstellungen unter „Apps“.', buttons: ['Installieren', 'Abbrechen'], defaultId: 0, cancelId: 1, noLink: true });
  if (r.response !== 0) return false; await s.padInstall(); return true;
});
const sendProfiles = () => { for (const s of sessions.values()) s.emit('profiles', { list: P.all(store.settings()), std: P.standard(store.settings()) }); if (home) home.webContents.send('home', 'refresh'); };
const anyWin = (e) => isHome(e) || winInfo.has(e.sender.id); const putProfiles = (l) => { store.setSettings({ profiles: P.setAll(l) }); sendProfiles(); };
handle('profile-put', anyWin, (_, p) => { const l = [...P.all(store.settings())]; const id = String(p.id || crypto.randomUUID()); const i = l.findIndex((x) => x.id === id); const n = { ...p, id }; if (i < 0) l.push(n); else l[i] = n; putProfiles(l); return id; });
handle('profile-del', anyWin, (_, id) => putProfiles(P.all(store.settings()).filter((x) => x.id !== id))); handle('profile-std', anyWin, (_, id) => { store.setSettings({ profile: String(id) }); sendProfiles(); }); H('profiles-reset', () => { store.setSettings({ profiles: null, profile: '' }); sendProfiles(); });
S('options', ({ session: s, info }, p) => { const ok = ['scale', 'quality', 'viewOnly', 'ctrlCmd', 'swapCmd', 'clipboard', 'monitor', 'regions', 'sound']; const q = Object.fromEntries(Object.entries(p).filter(([k]) => ok.includes(k))); if ('profile' in p) q.profile = String(p.profile || '').slice(0, 40); if ('tune' in p) q.tune = p.tune ? P.clean(p.tune, true) : null; if ('monitor' in q) info.monitor = q.monitor; store.patch(s.conn.id, q); if (!store.get(s.conn.id)) Object.assign(s.conn, q); if ('profile' in q && home) home.webContents.send('home', 'refresh'); });
S('new-window', ({ session: s }, monitor) => openWindow(s, monitor));
const screenOf = (win) => { const d = require('electron').screen.getDisplayMatching(win.getBounds()); const t = process.env.REMOTELINK_TEST_SCREEN && !app.isPackaged ? process.env.REMOTELINK_TEST_SCREEN.split('x').map(Number) : require('./nativ').size(d, process.platform); return { w: t[0], h: t[1], hz: Math.round(d.displayFrequency) || 60 }; };
S('fit', ({ session: s, win }, monitor) => { const d = screenOf(win); s.fit(win, monitor, [d.w, d.h]); });
S('vmon', async ({ session: s, win }, on) => {
  const k = s.ctl?.info.vmon; if (!k) return false;
  if (on && k === 'none') {
    const r = await dialog.showMessageBox(win, { type: 'question', message: 'Virtuellen Monitor am anderen PC einrichten?', detail: 'Damit der andere PC auch ohne eingeschalteten Monitor ein volles Bild hat, braucht Windows einen Treiber. Das ist der freie „Virtual Display Driver“ 26.12.3.\n\nEr ist gültig unterschrieben, aber nicht von Microsoft selbst. Windows würde deshalb nachfragen, ob du dem Hersteller vertraust; mit „Einrichten“ beantwortest du das hier. RemoteLink trägt den Hersteller nur für die Installation ein und nimmt ihn danach wieder heraus.\n\nDer andere PC lädt den Treiber direkt von GitHub und prüft ihn. Der virtuelle Monitor ist nur an, solange du verbunden bist. Entfernt wird der Treiber zusammen mit dem RemoteLink-Server.', buttons: ['Einrichten', 'Abbrechen'], defaultId: 0, cancelId: 1, noLink: true });
    if (r.response !== 0) return false; s.emit('notice', 'Der virtuelle Monitor wird eingerichtet, das kann eine Minute dauern.'); await s.vmonInstall();
  }
  await s.vmonSet(!!on, screenOf(win)); return true;
});
S('chat', ({ session: s }, t) => s.tell({ op: 'chat', text: String(t).slice(0, 2000) })); S('call', async ({ session: s }, on) => { if (on) await micOk(); s.tell({ op: 'call', on: !!on }); }); S('voice-open', ({ session: s, win }, id, kind) => { s.openTalk(win, String(id), kind === 'cam' ? 'cam' : 'voice'); });
S('draw', ({ session: s }, d) => s.tell({ op: 'draw', draw: { monitor: String(d.monitor || '').slice(0, 64), kind: String(d.kind), n: d.n | 0, col: d.col | 0, keep: !!d.keep, pts: d.pts } }));
S('shutdown', async ({ session: s, win }) => {
  const r = await dialog.showMessageBox(win, { type: 'warning', message: 'Anderen PC herunterfahren?', detail: 'Nicht gespeicherte Arbeit geht dort verloren. Danach ist der PC aus. Von hier aus einschalten geht nur, wenn dort Wake-on-LAN eingerichtet ist, sonst muss ihn jemand vor Ort einschalten.', buttons: ['Herunterfahren', 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true });
  if (r.response !== 0) return false; await s.shutdown(); return true;
});
S('restart', async ({ session: s, win }, safe) => {
  const r = await dialog.showMessageBox(win, { type: 'warning', message: safe ? 'Anderen PC im abgesicherten Modus neu starten?' : 'Anderen PC neu starten?', detail: `Nicht gespeicherte Arbeit geht dort verloren. RemoteLink verbindet sich von selbst wieder, sobald der PC bereit ist.${safe ? '\n\nDer PC startet einmal im abgesicherten Modus mit Netzwerk, der Start danach ist wieder ein normaler. Ist der PC nur über WLAN oder ein VPN-Programm verbunden, kommt er so vielleicht nicht ins Netz. Dann hilft nur, ihn vor Ort neu zu starten.' : ''}`, buttons: ['Neu starten', 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true });
  if (r.response !== 0) return false; await s.restart(!!safe); return true;
});
S('sas', ({ session: s }) => s.ctl && s.ctl.send({ op: 'sas' }));
S('privacy', async ({ session: s, win }, on) => {
  if (!s.ctl) return; if (on && !store.settings().privacyKnown) {
    const r = await dialog.showMessageBox(win, { type: 'question', message: 'Bildschirm am anderen PC ausblenden?', detail: 'Dort ist dann alles schwarz, du siehst weiter das normale Bild. Maus und Tastatur sind vor Ort gesperrt.\n\nBeendest du die Verbindung oder bricht sie ab, während ausgeblendet ist, wird der PC gesperrt. Zum Weiterarbeiten braucht man dort dann das Windows-Kennwort. Willst du das nicht, blende den Bildschirm vorher wieder ein.', buttons: ['Ausblenden', 'Abbrechen'], defaultId: 0, cancelId: 1, checkboxLabel: 'Nicht mehr fragen', noLink: true });
    if (r.response !== 0) return; if (r.checkboxChecked) store.setSettings({ privacyKnown: true });
  }
  if (s.ctl) s.ctl.send({ op: 'privacy', on: !!on });
});
S('clip-sync', ({ session: s }) => { if (!s.own && !(s.ssh && !s.ssh.closed && s.conn.type === 'mac')) { s.lastClip = null; s.pushClip(); } });
S('clip-text', () => clipboard.readText());
S('clip-from-vnc', ({ session: s }, t) => { if (!(s.conn.type === 'mac' && s.ssh && !s.ssh.closed)) s.remoteClip(String(t)); });
S('fs-places', async ({ session: s }) => { const f = await s.files(); return { places: f.places, sep: f.sep }; });
S('fs-list', async ({ session: s }, p) => (await s.files()).list(p));
S('fs-mkdir', async ({ session: s }, p) => (await s.files()).mkdir(p));
S('fs-rename', async ({ session: s }, a, b) => (await s.files()).rename(a, b));
S('fs-remove', async ({ session: s, win }, list) => {
  const r = await dialog.showMessageBox(win, { type: 'warning', message: list.length === 1 ? `„${list[0].name}“ am Zielgerät endgültig löschen?` : `${list.length} Einträge am Zielgerät endgültig löschen?`, detail: 'Die Dateien landen nicht im Papierkorb.', buttons: ['Löschen', 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true });
  if (r.response !== 0) return false; const f = await s.files(); for (const e of list) await f.remove(e.path); return true;
});
S('upload', async ({ session: s, win }, dir, files) => {
  if (!files) { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: 'Dateien zum Übertragen wählen' }); if (r.canceled) return; files = r.filePaths; }
  s.transfers.add({ kind: 'up', files, dir: dir || (await s.files()).places[0].path });
});
S('download', async ({ session: s, win }, files, ask) => {
  let dir = app.getPath('downloads'); if (ask) { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Speichern in' }); if (r.canceled) return; dir = r.filePaths[0]; }
  s.transfers.add({ kind: 'down', files, dir });
});
S('cancel-transfer', ({ session: s }, id) => s.transfers.cancel(id));
S('reveal', ({ session: s }, id) => { const j = s.transfers.jobs.find((x) => x.id === id); if (j && j.result) shell.showItemInFolder(j.result); });
S('s-tv-options', (_, o) => cast.options(o)); S('s-tv-status', () => cast.status()); S('s-tv-state', () => cast.state()); S('s-tv-displays', () => cast.displays()); S('s-tv-stop', (_, id) => cast.stop(id));
S('s-tv-pin', (_, id, code) => cast.pin(String(id), code));
S('s-tv-links-stop', () => cast.stopLinks()); S('s-tv-link', async ({ session: s }, { monitor }) => { if (!s.own) throw new Error('Das geht nur mit Windows-PCs, auf denen RemoteLink läuft.'); clipboard.writeText(await cast.link({ monitor, target: s.target() })); });
S('s-tv-start', ({ session: s }, { displays, monitor }) => { if (!s.own) throw new Error('Das geht nur mit Windows-PCs, auf denen RemoteLink läuft.'); return cast.start({ displays, monitor, title: s.conn.name || s.conn.host, target: s.target() }); });
S('home', () => showHome());
ipcMain.on('chan-send', (e, id, d) => { const i = winInfo.get(e.sender.id); const c = i && i.session.chans.get(id); if (c && c.sock && c.win.webContents === e.sender) { if (c.send) c.send(Buffer.from(d)); else c.sock.write(Buffer.from(d)); } });
ipcMain.on('chan-close', (e, id) => { const i = winInfo.get(e.sender.id); const c = i && i.session.chans.get(id); if (c && c.win.webContents === e.sender) i.session.closeChan(id); });

app.on('web-contents-created', (_, wc) => { wc.on('will-navigate', (e) => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: 'deny' })); });
const idleApp = () => !sessions.size && !source.active() && !record.active() && !macbild.active() && !cast.busy() && !panel.active() && !share.busy() && (!home || !home.isVisible() || (!home.isFocused() && powerMonitor.getSystemIdleTime() > 300));
// Von einem anderen Gerät angestoßen: auch dann aktualisieren, wenn hier nur „Bescheid geben“ eingestellt ist
const pullUpdate = (argv) => updater.background(idleApp, () => store.setSettings({ startHidden: !home || !home.isVisible() }), argv.includes('--beta')).then(() => { if (!home && !tray.active() && updater.get().state !== 'ready') setTimeout(() => { if (!home && !tray.active() && !sessions.size) app.quit(); }, 60000); }).catch(logErr);
app.on('second-instance', (_, argv) => { if (argv.includes('--cast-source')) source.ensure().catch(logErr); else if (argv.includes('--panel')) panel.ensure(); else if (argv.includes('--aktualisieren')) pullUpdate(argv); else if (linkIn(argv)) joinArgs(argv); else showHome(); }); app.on('activate', showHome);
app.on('window-all-closed', () => { if (!isMac && !tray.active()) app.quit(); });
app.whenReady().then(() => {
  // Rechtschreibprüfung aus: sonst lädt Chromium Wörterbücher von Google-Servern
  session.defaultSession.setSpellCheckerDictionaryDownloadURL('app://ui/kein-woerterbuch/'); session.defaultSession.setSpellCheckerEnabled(false);
  nativeTheme.themeSource = store.settings().theme;
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  const allowed = ['fullscreen', 'keyboardLock', 'pointerLock'];
  // Mikrofon nur für Gespräche, die Kamera nur kurz nach dem Einschalten
  const talks = (wc) => !!wc && (winInfo.has(wc.id) || panel.isPanel(wc));
  session.defaultSession.setPermissionRequestHandler((wc, p, cb, d) => cb(allowed.includes(p) || (p === 'media' && talks(wc) && (d.mediaTypes || []).every((x) => x === 'audio' || (x === 'video' && camOk.has(wc.id))))));
  session.defaultSession.setPermissionCheckHandler((wc, p, _, d) => allowed.includes(p) || (p === 'media' && talks(wc) && (d.mediaType === 'audio' || (d.mediaType === 'video' && camOk.has(wc.id)))));
  ui.serve(session.defaultSession); source.init(); macbild.serve(logErr); const chosen = features.fromSetup(); if (chosen) { store.setSettings({ autostart: !!chosen.autostart }); features.remember(); }
  record.start({ bg, webPreferences, changed: (s) => tray.recording(s.state === 'läuft' ? () => stopRec().catch(logErr) : null) });
  panel.start({ bg, icon, webPreferences, error: (t) => { if (home) home.webContents.send('home', 'panel-error', t); }, changed: (s) => { tray.people(s.list, (id) => { try { panel.end(id, 0); } catch (e) { logErr(e); } }); if (home) home.webContents.send('home', 'people', s); } });
  const hidden = process.argv.includes('--tray') || !!store.settings().startHidden; store.setSettings({ startHidden: false });
  if (process.argv.includes('--panel')) { startTray(); setTimeout(() => { if (!tray.active() && !BrowserWindow.getAllWindows().length) app.quit(); }, 60000); } else if (process.argv.includes('--aktualisieren')) { startTray(); pullUpdate(process.argv); } else if (process.argv.includes('--cast-source')) { source.ensure().catch(logErr); source.idle(); } else if (linkIn(process.argv)) { startTray(); if (!tray.active()) showHome(); joinArgs(process.argv); } else { startTray(); if (!hidden || !tray.active()) showHome(); }
  // Außerhalb von „Programme“ kann sich die App nicht selbst aktualisieren, und macOS vergisst leichter ihre Erlaubnisse
  if (isMac && app.isPackaged && !hidden && !app.isInApplicationsFolder() && !store.settings().moveAsked) {
    dialog.showMessageBox({ type: 'question', message: 'RemoteLink in den Ordner „Programme“ verschieben?', detail: 'Nur dort funktionieren automatische Updates zuverlässig. RemoteLink startet danach neu.', buttons: ['Verschieben', 'Nicht jetzt'], defaultId: 0, cancelId: 1 }).then((r) => { store.setSettings({ moveAsked: true }); if (r.response === 0) app.moveToApplicationsFolder({ conflictHandler: () => true }); }).catch(logErr);
  }
  applyAutostart(); if (app.isPackaged && !PROBE) app.setAsDefaultProtocolClient('remotelink');
  if (app.isPackaged) share.autoUpdate();
  updater.useBeta(() => !!store.settings().beta); updater.onChange((u) => { if (home) home.webContents.send('home', 'update', u); });
  const auto = () => {
    const m = updateMode(); if (m === 'notify') updater.check();
    if (m === 'auto') updater.background(idleApp, () => store.setSettings({ startHidden: !home || !home.isVisible() })).catch(logErr);
  };
  if (app.isPackaged) { setTimeout(auto, 5000); setInterval(auto, 12 * 3600 * 1000); }
});
