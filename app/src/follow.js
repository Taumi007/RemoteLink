'use strict';
// Findet einen gespeicherten Windows-PC wieder, wenn er im Netz eine neue Adresse bekommen hat.
// Erkannt wird er am Salz seines Servers (zufällig je Einrichtung). Das kann jeder mitlesen, deshalb gilt
// eine neue Adresse erst, wenn sich der PC dort mit dem gespeicherten Passwort auch ausgewiesen hat.
const nodeNet = require('net'); const A = require('./link'); const net = require('./net'); const store = require('./store');
const LOST = ['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EAI_NODATA', 'closed', 'protocol', 'auth', 'key'];
const lost = (e) => !!e && LOST.includes(e.code);
const wrong = new Set(); // schon mit dem Passwort geprüft und abgelehnt; nicht wiederholen, sonst sperrt der Server

// cred: { password } oder { token }. Liefert { host, port } oder null.
async function locate(c, cred, found) {
  if (c.type !== 'windows') return null; const port = net.portOf(c); const secret = cred.token || cred.password;
  const list = (found || await net.discover()).filter((d) => d.type === 'windows' && !(d.host === c.host && d.port === port));
  const hits = await Promise.all(list.map(async (d) => {
    // Noch nie verbunden, seit es diese Erkennung gibt: dann zählt der Name, und das Passwort muss passen
    if (c.pcid) { const h = await A.peek(d.host, d.port).catch(() => null); if (!h || h.salt !== c.pcid) return null; } else if (!secret || String(c.name || '').toLowerCase() !== d.name.toLowerCase()) return null;
    if (!secret) return { d, proven: false };
    const k = `${c.id}|${d.host}|${d.port}|${cred.token ? cred.token.sid : cred.password}`; if (wrong.has(k)) return null;
    try { const r = await A.open({ host: d.host, port: d.port, fp: c.fp, ...cred }, 'test', {}, 6000); r.sock.destroy(); return { d, proven: true }; } catch (e) { if (['auth', 'session', 'mitm', 'key'].includes(e.code)) wrong.add(k); return null; }
  }));
  const hit = hits.find(Boolean); if (!hit) return null; return { host: hit.d.host, port: hit.d.port, proven: hit.proven };
}
// Nur Adressen ersetzen; wer einen Namen eingetragen hat, behält ihn
function remember(c, at) { if (!store.get(c.id) || !nodeNet.isIP(c.host) || (c.host === at.host && net.portOf(c) === at.port)) return false; store.patch(c.id, { host: at.host, port: at.port }); return true; }

// Nach einer Netzwerksuche: Wer unter der alten Adresse fehlt und woanders auftaucht, wird umgetragen
async function refresh(found) {
  const moved = [];
  for (const v of store.list()) {
    const c = store.get(v.id); if (!c || c.type !== 'windows' || !nodeNet.isIP(c.host) || found.some((d) => d.host === c.host && d.port === net.portOf(c))) continue;
    const password = store.password(c.id); if (!password) continue; const at = await locate(c, { password }, found); if (!at || !at.proven) continue;
    if (await A.open({ host: c.host, port: net.portOf(c), password, fp: c.fp }, 'test', {}, 2500).then((r) => { r.sock.destroy(); return true; }, () => false)) continue; // alte Adresse geht noch
    if (remember(c, at)) moved.push({ name: c.name || at.host, host: at.host });
  }
  return moved;
}
module.exports = { locate, remember, refresh, lost };
