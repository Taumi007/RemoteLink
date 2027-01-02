'use strict';
// Am Mac: Solange ein Spiel die Maus gefangen hat, soll macOS jede Bewegung einzeln melden statt mehrere zusammenzufassen.
const path = require('path'); const fs = require('fs'); let mod; const users = new Map(); // webContents.id -> letzter Stand
function load(log) {
  if (mod !== undefined) return mod; mod = null; const f = process.env.REMOTELINK_MAUS || path.join(process.resourcesPath || '', 'remotelink-maus.node');
  if (process.platform === 'darwin' || process.env.REMOTELINK_MAUS) try { if (fs.existsSync(f)) mod = require(f); } catch (e) { log(e); } return mod;
}
// Liefert bei an = true, wie viele Bewegungen je Sekunde macOS und die App seit dem letzten Aufruf gesehen haben
function each(id, on, log = () => {}) {
  const m = load(log); if (!m) return null; if (!on) { if (users.delete(id) && !users.size) m.each(false); return null; }
  const c = { ...m.count(), t: Date.now() }; const p = users.get(id); if (!p) m.each(true); users.set(id, c); const s = p && (c.t - p.t) / 1000; return s > 0.2 ? { mac: Math.round((c.mac - p.mac) / s), app: Math.round((c.app - p.app) / s) } : null;
}
module.exports = { each };
