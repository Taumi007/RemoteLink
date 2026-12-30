'use strict';
// Updates von GitHub. Installierte Windows-Version: laden und installieren.
// Portable Version und Mac (ohne Apple-Signatur kein Selbst-Update möglich): Hinweis mit Link.
const { app, shell, net } = require('electron'); const fs = require('fs'); const path = require('path');
const REPO = 'Taumi007/RemoteLink'; const PAGE = `https://github.com/${REPO}/releases/latest`;
const testUrl = app.isPackaged ? '' : process.env.REMOTELINK_UPDATE_URL || '';

const logErr = (e) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'fehler.log'), `${new Date().toISOString()} Update: ${e.message}\n`); } catch { /* egal */ } };
let state = { state: 'idle', current: app.getVersion() }; let notify = () => {}; let up = null; let busy = null;
const set = (s) => { state = { current: app.getVersion(), auto: canInstall(), ...s }; notify(state); return state; };
const canInstall = () => !!testUrl || (process.platform === 'win32' && app.isPackaged && fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall RemoteLink.exe')));
const newer = (a, b) => { const p = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map(Number); const [x, y] = [p(a), p(b)]; for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

function updater() {
  if (up) return up;
  const { NsisUpdater } = require('electron-updater');
  up = new NsisUpdater(testUrl ? { provider: 'generic', url: testUrl } : { provider: 'github', owner: REPO.split('/')[0], repo: REPO.split('/')[1] });
  if (testUrl) { up.forceDevUpdateConfig = true; up.updateConfigPath = process.env.REMOTELINK_UPDATE_CONFIG; }
  up.autoDownload = false; up.autoInstallOnAppQuit = false; up.allowDowngrade = false; up.disableWebInstaller = true; up.logger = null; up.on('error', () => {});
  up.on('download-progress', (p) => set({ state: 'loading', version: state.version, percent: Math.round(p.percent) }));
  return up;
}
async function latest() {
  if (canInstall()) { const r = await updater().checkForUpdates(); return r && r.updateInfo.version; }
  const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000), credentials: 'omit' });
  if (r.status === 404) return null; if (!r.ok) throw new Error(`HTTP ${r.status}`); return String((await r.json()).tag_name).replace(/^v/, '');
}
async function check() {
  if (busy || ['loading', 'ready'].includes(state.state)) return state;
  busy = (async () => {
    try { const v = await latest(); return set(v && newer(v, app.getVersion()) ? { state: 'available', version: v } : { state: 'current' }); } catch (e) { logErr(e); return set({ state: 'error', error: /404/.test(e.message) ? 'Auf GitHub wurde noch keine Version gefunden.' : 'GitHub ist gerade nicht erreichbar.' }); } finally { busy = null; }
  })();
  return busy;
}
async function install() {
  if (state.state !== 'available') return state;
  if (!canInstall()) { await shell.openExternal(PAGE); return state; }
  const { version } = state; set({ state: 'loading', version, percent: 0 });
  try { await updater().downloadUpdate(); return set({ state: 'ready', version }); } catch (e) { return set({ state: 'available', version, error: `Update wurde nicht geladen: ${/sha512/i.test(e.message) ? 'Prüfsumme stimmt nicht.' : 'Verbindung prüfen und noch einmal versuchen.'}` }); }
}
// Vollautomatisch: laden, dann einbauen, sobald niemand RemoteLink benutzt
let waiting = null;
async function background(idle, before) {
  await check(); if (state.state === 'available' && canInstall()) await install(); if (state.state !== 'ready' || waiting) return;
  const go = () => { if (idle()) { clearInterval(waiting); waiting = null; before(); up.quitAndInstall(true, true); } }; waiting = setInterval(go, 60000); go();
}
module.exports = { background, check, install, newer, get: () => state, restart: () => { if (state.state === 'ready') updater().quitAndInstall(true, true); }, onChange: (f) => { notify = f; } };
