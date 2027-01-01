'use strict';
// Am Mac: gibt den eigenen Bildschirm als Video her. Erreichbar nur über eine Datei im Benutzerordner, also
// für den angemeldeten Benutzer selbst; von außen führt der Weg über dessen SSH-Anmeldung.
const { app } = require('electron'); const { spawn } = require('child_process'); const fs = require('fs'); const net = require('net'); const os = require('os'); const path = require('path');
const exe = process.env.REMOTELINK_BILD || path.join(process.resourcesPath || '', 'remotelink-bild'); const running = new Set();
const socket = () => process.env.REMOTELINK_BILD_LISTEN || path.join(os.homedir(), 'Library', 'Application Support', 'RemoteLink', 'bild.sock');
function serve(log) {
  if (process.platform !== 'darwin' && !process.env.REMOTELINK_BILD) return; if (!fs.existsSync(exe)) return; const f = socket();
  const srv = net.createServer((s) => {
    const p = spawn(exe, { stdio: ['pipe', 'pipe', 'ignore'] }); running.add(p); const end = () => { running.delete(p); p.kill(); s.destroy(); };
    s.pipe(p.stdin); p.stdout.pipe(s); for (const x of [s, p, p.stdin]) x.on('error', end); s.on('close', end); p.on('exit', () => { running.delete(p); s.end(); });
  });
  srv.on('error', (e) => log(e));
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.rmSync(f, { force: true }); const old = process.umask(0o177); try { srv.listen(f); } finally { process.umask(old); } } catch (e) { log(e); return; }
  app.on('will-quit', () => { for (const p of running) p.kill(); srv.close(); });
}
module.exports = { exe, serve, active: () => running.size > 0 };
