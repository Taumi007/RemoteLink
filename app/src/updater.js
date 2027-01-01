'use strict';
// Updates von GitHub. Installierte Windows-Version: laden und installieren.
// Mac: siehe macupdate.js. Portable Version, oder wenn der Ordner schreibgeschützt ist: Hinweis mit Link.
const { app, shell, net } = require('electron'); const fs = require('fs'); const path = require('path'); const M = require('./macupdate'); const signed = require('./signed');
const REPO = 'Taumi007/RemoteLink'; const PAGE = () => (state.beta && state.version ? `https://github.com/${REPO}/releases/tag/v${state.version}` : `https://github.com/${REPO}/releases/latest`); const P = require('./releases');
const testUrl = app.isPackaged ? '' : process.env.REMOTELINK_UPDATE_URL || '';
const testKey = app.isPackaged ? undefined : process.env.REMOTELINK_UPDATE_KEY; const signedList = (v) => signed.load((u, o) => net.fetch(u, o), testUrl || `https://github.com/${REPO}/releases/download/v${v}/`, v, testKey);

const logErr = (e) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'fehler.log'), `${new Date().toISOString()} Update: ${e.message}\n`); } catch { /* egal */ } };
let wantBeta = () => false; let once = false; const beta = () => once || wantBeta(); const LIST = (!app.isPackaged && process.env.REMOTELINK_RELEASES_URL) || `https://api.github.com/repos/${REPO}/releases?per_page=10`;
let state = { state: 'idle', current: app.getVersion() }; let notify = () => {}; let up = null; let busy = null;
const set = (s) => { state = { current: app.getVersion(), auto: canInstall(), ...s }; notify(state); return state; };
const mac = process.platform === 'darwin' && app.isPackaged; const macReady = mac && M.possible(process.execPath); let rel = null;
if (macReady) { try { M.cleanup(process.execPath); } catch { /* nächstes Mal */ } }
const canInstall = () => !!testUrl || macReady || (process.platform === 'win32' && app.isPackaged && fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall RemoteLink.exe')));
const newer = (a, b) => { const p = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map(Number); const [x, y] = [p(a), p(b)]; for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

let upFor = '';
// Der Updater kennt nur die letzte normale Veröffentlichung. Eine Beta bekommt er darum mit ihrer genauen Adresse.
function updater(version = upFor) {
  if (up && upFor === version) return up; upFor = version;
  const { NsisUpdater } = require('electron-updater');
  up = new NsisUpdater(testUrl ? { provider: 'generic', url: testUrl } : version ? { provider: 'generic', url: `https://github.com/${REPO}/releases/download/v${version}/` } : { provider: 'github', owner: REPO.split('/')[0], repo: REPO.split('/')[1] });
  if (testUrl) { up.forceDevUpdateConfig = true; up.updateConfigPath = process.env.REMOTELINK_UPDATE_CONFIG; }
  up.autoDownload = false; up.autoInstallOnAppQuit = false; up.allowDowngrade = false; up.disableWebInstaller = true; up.logger = null; up.on('error', () => {});
  up.on('download-progress', (p) => set({ state: 'loading', version: state.version, percent: Math.round(p.percent) }));
  return up;
}
async function latest() {
  if (beta()) {
    const r = await net.fetch(LIST, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000), credentials: 'omit' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); rel = P.pick(await r.json()); if (!rel) return null; const v = rel.tag_name.slice(1);
    if (canInstall() && !mac && newer(v, app.getVersion())) { const u = await updater(v).checkForUpdates(); if (!u || u.updateInfo.version !== v) throw new Error('latest.yml passt nicht'); } return v;
  }
  if (canInstall() && !mac) { const r = await updater('').checkForUpdates(); return r && r.updateInfo.version; }
  const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000), credentials: 'omit' });
  if (r.status === 404) return null; if (!r.ok) throw new Error(`HTTP ${r.status}`); rel = await r.json(); return String(rel.tag_name).replace(/^v/, '');
}
async function check() {
  if (busy || ['loading', 'ready'].includes(state.state)) return state;
  busy = (async () => {
    try { const v = await latest(); return set(v && newer(v, app.getVersion()) ? { state: 'available', version: v, beta: !!(beta() && rel && rel.prerelease) } : { state: 'current' }); } catch (e) { logErr(e); return set({ state: 'error', error: /404/.test(e.message) ? 'Auf GitHub wurde noch keine Version gefunden.' : 'GitHub ist gerade nicht erreichbar.' }); } finally { busy = null; }
  })();
  return busy;
}
// Der Updater prüft nur, ob der Download heil ist. Ob er von uns stammt, sagt erst die Unterschrift.
async function loadWindows(version, list) {
  const files = await updater().downloadUpdate(); const f = files.find((x) => x.endsWith('.exe')); const good = ['x64', 'arm64'].map((a) => list[`RemoteLink-Setup-${version}-${a}.exe`]).filter(Boolean);
  if (!f || !good.includes(await signed.hash(f))) { for (const x of files) fs.rmSync(x, { force: true }); up = null; await updater().checkForUpdates().catch(() => {}); throw signed.bad('Die Unterschrift des Updates stimmt nicht.'); }
}
async function install() {
  if (state.state !== 'available') return state;
  if (!canInstall()) { await shell.openExternal(PAGE()); return state; }
  const { version } = state; set({ state: 'loading', version, percent: 0 });
  try { const list = await signedList(version);
    if (mac) { const a = M.pick(rel, process.arch); if (a) { if (!list[a.name]) throw signed.bad('Für dieses Update gibt es keine Prüfsumme.'); a.digest = `sha256:${list[a.name]}`; } }
    if (mac) await M.prepare((u, o) => net.fetch(u, o), rel, process.execPath, process.arch, 'app.remotelink.desktop', (percent) => set({ state: 'loading', version, percent })); else await loadWindows(version, list);
    return set({ state: 'ready', version }); } catch (e) { logErr(e); return set({ state: 'available', version, error: `Update wurde nicht geladen: ${e.show ? e.show : /sha512/i.test(e.message) ? 'Prüfsumme stimmt nicht.' : 'Verbindung prüfen und noch einmal versuchen.'}` }); }
}
function restart() {
  if (state.state !== 'ready') return; if (!mac) { updater().quitAndInstall(true, true); return; }
  try { M.swap(process.execPath); } catch (e) { logErr(e); set({ state: 'available', version: state.version, error: 'macOS hat das Austauschen verhindert. Bitte die neue Version von Hand in „Programme“ ziehen.' }); shell.openExternal(PAGE()); return; }
  if (!process.env.REMOTELINK_PROBE) M.reopen(process.execPath); app.quit(); setTimeout(() => app.exit(0), 5000);
}
// Vollautomatisch: laden, dann einbauen, sobald niemand RemoteLink benutzt
let waiting = null;
async function background(idle, before, withBeta = false) {
  if (withBeta && state.state !== 'ready') once = true;
  await check(); if (state.state === 'available' && canInstall()) await install(); if (state.state !== 'ready' || waiting) return;
  const go = () => { if (idle()) { clearInterval(waiting); waiting = null; before(); restart(); } }; waiting = setInterval(go, 60000); go();
}
module.exports = { background, check, install, newer, get: () => state, restart, useBeta: (f) => { wantBeta = f; }, onChange: (f) => { notify = f; } };
