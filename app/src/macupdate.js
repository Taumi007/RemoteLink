'use strict';
// Selbst-Update am Mac. Der Updater von Electron verlangt eine gekaufte Apple-Signatur, darum hier von Hand:
// ZIP von GitHub laden, Prüfsumme und Paket prüfen, daneben auspacken, tauschen, neu öffnen.
const { execFile, spawn } = require('child_process'); const crypto = require('crypto'); const fs = require('fs'); const path = require('path');
const run = (f, a) => new Promise((res, rej) => execFile(f, a, { encoding: 'utf8' }, (e, out, err) => (e ? rej(new Error(`${path.basename(f)}: ${String(err || e.message).trim().slice(0, 300)}`)) : res(out.trim()))));
const bad = (m) => Object.assign(new Error(m), { show: m });

const bundleOf = (exe) => path.resolve(exe, '../../..'); const stageOf = (b) => path.join(path.dirname(b), '.RemoteLink-Update');
// Aus „Downloads“ gestartet liegt die App evtl. an einem schreibgeschützten Ersatzort (App Translocation)
function possible(exe) {
  const b = bundleOf(exe); if (!b.endsWith('.app') || b.includes('/AppTranslocation/') || b.startsWith('/Volumes/')) return false;
  try { fs.accessSync(path.dirname(b), fs.constants.W_OK); fs.accessSync(b, fs.constants.W_OK); return true; } catch { return false; }
}
const pick = (rel, arch) => rel.assets.find((a) => a.name === `RemoteLink-Mac-${String(rel.tag_name).replace(/^v/, '')}-${arch}.zip`);

async function download(fetch, asset, file, progress) {
  const want = /^sha256:([0-9a-f]{64})$/.exec(asset.digest || ''); if (!want) throw bad('Für dieses Update gibt es keine Prüfsumme.');
  const r = await fetch(asset.browser_download_url, { credentials: 'omit' }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const h = crypto.createHash('sha256'); const f = await fs.promises.open(file, 'w'); let n = 0; let last = -1;
  try { for await (const c of r.body) { h.update(c); await f.write(c); n += c.length; const p = Math.floor(n / asset.size * 100); if (p !== last) { last = p; progress(p); } } } finally { await f.close(); }
  if (h.digest('hex') !== want[1]) { fs.rmSync(file, { force: true }); throw bad('Prüfsumme stimmt nicht.'); }
}
// Legt die geprüfte neue Fassung neben die alte
async function prepare(fetch, rel, exe, arch, id, progress) {
  const a = pick(rel, arch); if (!a) throw bad('Für diesen Mac gibt es noch keine Datei.'); const dir = stageOf(bundleOf(exe)); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
  try {
    const zip = path.join(dir, 'neu.zip'); await download(fetch, a, zip, progress); await run('/usr/bin/ditto', ['-xk', zip, path.join(dir, 'neu')]); fs.rmSync(zip);
    const app = path.join(dir, 'neu', 'RemoteLink.app'); await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    const info = (k) => run('/usr/bin/plutil', ['-extract', k, 'raw', path.join(app, 'Contents', 'Info.plist')]);
    if (await info('CFBundleIdentifier') !== id || await info('CFBundleShortVersionString') !== String(rel.tag_name).replace(/^v/, '')) throw bad('Das geladene Paket ist nicht das erwartete.');
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}
function swap(exe) {
  const b = bundleOf(exe); const dir = stageOf(b); const old = path.join(dir, 'alt.app'); fs.renameSync(b, old);
  try { fs.renameSync(path.join(dir, 'neu', 'RemoteLink.app'), b); } catch (e) { fs.renameSync(old, b); throw e; }
}
// Erst öffnen, wenn diese Fassung beendet ist. "open" startet wie ein Doppelklick, damit die Mac-Erlaubnisse gelten.
function reopen(exe, pid = process.pid) { spawn('/bin/sh', ['-c', 'n=0; while kill -0 "$1" 2>/dev/null && [ $n -lt 100 ]; do sleep 0.2; n=$((n+1)); done; exec /usr/bin/open "$2"', 'sh', String(pid), bundleOf(exe)], { detached: true, stdio: 'ignore' }).unref(); }
const cleanup = (exe) => fs.rmSync(stageOf(bundleOf(exe)), { recursive: true, force: true });
module.exports = { possible, pick, download, prepare, swap, reopen, cleanup };
