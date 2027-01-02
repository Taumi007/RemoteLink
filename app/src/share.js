'use strict';
// "Dieser PC": den eigenen Server als Windows-Dienst einrichten, prüfen, entfernen.
const { app } = require('electron'); const { execFile } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const A = require('./link'); const net = require('./net'); const store = require('./store'); const { newer } = require('./updater');

const exe = () => (app.isPackaged ? path.join(process.resourcesPath, 'server', 'remotelink-server.exe') : path.join(__dirname, '..', 'server', process.arch, 'remotelink-server.exe'));
const sys = (n) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', n);
const run = (f, a) => new Promise((res) => execFile(f, a, { windowsHide: true, encoding: 'utf8' }, (e, out) => res({ code: e ? e.code : 0, out: String(out) })));
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function status() {
  const base = { supported: process.platform === 'win32', name: os.hostname(), addresses: net.addresses(), port: store.settings().serverPort };
  if (process.platform === 'darwin' || (process.env.REMOTELINK_TEST_MAC && !app.isPackaged)) { // Am Mac gibt Apples Bildschirmfreigabe den Bildschirm her
    const on = (p) => net.tcp('127.0.0.1', p, 1500).then((s) => { s.destroy(); return true; }, () => false); const [screen, ssh] = await Promise.all([on(5900), on(22)]); base.mac = { screen, ssh, user: os.userInfo().username };
  }
  if (!base.supported) return base;
  const r = await run(sys('sc.exe'), ['query', 'RemoteLink']);
  base.installed = r.code === 0; base.running = /\bRUNNING\b/.test(r.out);
  if (base.running) {
    const h = await A.peek('127.0.0.1', base.port).catch(() => null);
    base.answering = !!h; base.version = h && h.version; base.outdated = !!h && newer(app.getVersion(), h.version);
    if (h) await A.openLocal(base.port).then(({ sock, info }) => { sock.destroy(); base.options = { viewOnly: !!info.viewOnly, allowAsk: !!info.allowAsk, allowSession: !!info.allowSession, notify: !!info.notify, strong: info.strong !== false, panel: !!info.panel }; }, () => {});
  }
  return base;
}

// Öffnet am Mac die passende Seite der Systemeinstellungen
const PANE = { screen: 'com.apple.Sharing-Settings.extension?Services_ScreenSharing', ssh: 'com.apple.Sharing-Settings.extension?Services_RemoteLogin', video: 'com.apple.preference.security?Privacy_ScreenCapture' };
async function pane(k) { if (process.platform === 'darwin' && Object.hasOwn(PANE, k)) await require('electron').shell.openExternal(`x-apple.systempreferences:${PANE[k]}`); }

async function elevated(args) {
  const result = path.join(os.tmpdir(), `remotelink-${crypto.randomUUID()}.txt`);
  const list = [...args, result].map((a) => psq(`"${a}"`)).join(',');
  const ps = `try{$p=Start-Process -FilePath ${psq(exe())} -ArgumentList ${list} -Verb RunAs -Wait -PassThru; exit $p.ExitCode}catch{exit 1223}`;
  const r = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps]);
  let msg = ''; try { msg = fs.readFileSync(result, 'utf8'); fs.unlinkSync(result); } catch { /* kein Ergebnis */ }
  if (r.code === 1223) throw new Error('Die Windows-Rückfrage wurde abgelehnt. Es wurde nichts geändert.');
  if (r.code !== 0 || msg !== 'ok') throw new Error(msg || `Einrichtung fehlgeschlagen (Code ${r.code}).`);
}

// Ohne Passwort werden nur die Einstellungen geändert; der Server behält sein Passwort
async function configure({ viewOnly, allowAsk, allowSession, notify, panel }) { await write({ panel: !!panel, viewOnly: !!viewOnly, allowAsk: !!allowAsk, allowSession: !!allowSession, notify: !!notify }); }
async function logins() { const { sock, info } = await A.openLocal(store.settings().serverPort, 'logins', {}, 5000); sock.destroy(); return info.list; }
async function write(cfg) {
  const f = path.join(os.tmpdir(), `remotelink-${crypto.randomUUID()}.json`); fs.writeFileSync(f, JSON.stringify(cfg), { mode: 0o600 });
  try { await elevated(['install', f]); } finally { fs.rmSync(f, { force: true }); }
}
async function install({ password, port, viewOnly, allowAsk, allowSession, notify, panel }) {
  if (typeof password !== 'string' || [...password].length < 14) throw new Error('Das Passwort muss mindestens 14 Zeichen haben.');
  const p = Number(port) || A.DEFAULT_PORT; if (p < 1024 || p > 65535) throw new Error('Der Port muss zwischen 1024 und 65535 liegen.');
  const salt = crypto.randomBytes(16); const key = await A.deriveKey(password, salt);
  await write({ salt: salt.toString('base64'), key: key.toString('base64'), port: p, panel: !!panel, viewOnly: !!viewOnly, allowAsk: !!allowAsk, allowSession: !!allowSession, notify: !!notify, strong: true });
  store.setSettings({ serverPort: p });
}
// Nach einem Update der App den Server nachziehen. Er lädt die Fassung selbst von GitHub und baut sie
// als Dienst ein, darum braucht es keine Windows-Rückfrage. Server bis 1.2 können das noch nicht.
let busy = false;
async function autoUpdate(tries = 0) {
  if (process.platform !== 'win32' || busy) return; busy = true; let again = 0;
  try {
    const s = await status(); if (!s.running || (s.answering && !s.outdated)) return;
    if (!s.answering) again = 1; else if (newer('1.3.0', s.version)) return; else {
      try { const r = await A.openLocal(s.port, 'update', { version: app.getVersion() }, 300000); r.sock.destroy(); again = 1; } catch (e) { again = e.code === 'busy' ? 10 : 30; }
    }
  } catch { again = 10; } finally { busy = false; if (again && tries < 100) setTimeout(() => autoUpdate(tries + 1), again * 60000); }
}
module.exports = { pane, exe, busy: () => busy, status, logins, install, configure, autoUpdate, update: () => elevated(['install', '-']), uninstall: () => elevated(['uninstall', '-']) };
