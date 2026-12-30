'use strict';
// Einladungen: ein Link, mit dem ein anderes Gerät im eigenen Netz oder VPN diesen PC einmalig steuern darf.
// Der Link enthält Adressen und einen Zufallsschlüssel, nicht das Passwort. Es ist kein Server dazwischen.
const os = require('os'); const nodeNet = require('net'); const A = require('./link'); const net = require('./net'); const store = require('./store');
const PREFIX = 'remotelink://einladung/'; const MAX = 24 * 60;
const port = () => store.settings().serverPort;

function encode(o) { return PREFIX + Buffer.from(JSON.stringify(o)).toString('base64url'); }
// Der Text kann aus einer Nachricht mit Drumherum stammen
function parse(text) {
  const m = /remotelink:\/\/einladung\/([A-Za-z0-9_-]{20,1000})/.exec(String(text).slice(0, 20000)); if (!m) throw new Error('Das ist kein Einladungslink von RemoteLink.'); let o; try { o = JSON.parse(Buffer.from(m[1], 'base64url').toString()); } catch { throw new Error('Der Einladungslink ist unvollständig.'); }
  const hosts = Array.isArray(o.h) ? o.h.filter((h) => typeof h === 'string' && nodeNet.isIPv4(h)).slice(0, 12) : []; const key = Buffer.from(String(o.k || ''), 'base64url'); if (!hosts.length || key.length !== 32 || !/^[\w-]{22}$/.test(o.s) || !(o.p > 0 && o.p < 65536)) throw new Error('Der Einladungslink ist unvollständig.');
  if (Number(o.e) * 1000 < Date.now()) throw new Error('Diese Einladung ist abgelaufen. Lass dir eine neue schicken.');
  return { name: String(o.n || hosts[0]).replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, '').slice(0, 40), hosts, port: Number(o.p), view: !!o.v, token: { sid: o.s, key } };
}
const TEXT = { denied: 'Die Einladung wurde nicht bestätigt.' };
async function local(extra, wait) {
  try { const { sock, info } = await A.openLocal(port(), 'invite', extra, wait); sock.destroy(); return info; } catch (e) {
    if (TEXT[e.code]) throw new Error(TEXT[e.code]); if (e.code === 'ECONNREFUSED') throw new Error('Schalte zuerst unter „Dieser PC“ die Freigabe ein.'); if (e.code === 'closed') throw new Error('Der Server auf diesem PC ist noch zu alt. Bitte unter „Dieser PC“ aktualisieren.'); throw e;
  }
}
async function create({ minutes = 60, view = false } = {}) {
  minutes = Math.round(Number(minutes)); if (!(minutes >= 1 && minutes <= MAX)) throw new Error('Ungültige Dauer.'); const r = await local({ op: 'create', minutes, view: !!view }, 75000);
  const h = net.addresses().map((a) => a.address).filter((a) => !a.startsWith('169.254.')).slice(0, 12); if (!h.length) throw new Error('Dieser PC ist mit keinem Netz verbunden.');
  return { link: encode({ n: os.hostname(), h, p: port(), s: r.sid, k: Buffer.from(r.key, 'base64').toString('base64url'), e: Math.floor(Date.now() / 1000) + minutes * 60, v: r.view ? 1 : 0 }), view: !!r.view };
}
const status = () => local({}, 5000); const revoke = () => local({ op: 'revoke' }, 5000);

// Unter welcher Adresse ist der einladende PC von hier aus erreichbar?
async function reach(i) {
  const tries = i.hosts.map((h) => A.open({ host: h, port: i.port, token: i.token }, 'test', {}, 8000).then((r) => { r.sock.destroy(); return h; }));
  try { return await Promise.any(tries); } catch (e) {
    const l = e.errors || []; const known = l.find((x) => ['session', 'auth', 'mitm', 'blocked'].includes(x.code)); if (known && known.code === 'session') throw new Error('Diese Einladung gilt nicht mehr. Sie ist abgelaufen, wurde zurückgezogen oder schon auf einem anderen Gerät benutzt.'); if (known) throw known;
    throw new Error(`„${i.name}“ ist nicht erreichbar. Einladungen funktionieren nur im gleichen Netz oder über VPN, und der PC muss eingeschaltet sein.`);
  }
}
// Einen anderen PC um Hilfe bitten. Stimmt dort jemand zu, fragt dessen App hier mit Vergleichszahl an.
async function offer({ host, port: p }) {
  if (!(await status()).allowSession) throw new Error('Schalte zuerst unter „Dieser PC“ → „Erlaubnisse“ das Fernsteuern ohne Passwort nach Rückfrage ein.');
  const h = await A.peek(host, p || A.DEFAULT_PORT).catch(() => { throw new Error('Der andere PC ist nicht erreichbar.'); }); if (!h.offer) throw new Error(h.ask ? 'Der andere PC kann das noch nicht. Dort muss RemoteLink 1.6 oder neuer laufen (nicht der Mini-Server).' : 'Der andere PC lässt keine Anfragen zu. Dort unter „Dieser PC“ → „Erlaubnisse“ einschalten oder ihm einen Einladungslink schicken.');
  await A.offer({ host, port: p }, os.hostname(), port());
}
// Aufruf durch den Dienst, nachdem hier jemand die Bitte angenommen hat
function helpArg(argv) {
  const a = argv.find((x) => x.startsWith('--helfen=')); if (!a) return null;
  try { const o = JSON.parse(Buffer.from(a.slice(9), 'base64url').toString()); return nodeNet.isIP(o.h) && o.p > 0 && o.p < 65536 ? { name: String(o.n || o.h).slice(0, 40), host: o.h, port: Number(o.p) } : null; } catch { return null; }
}
module.exports = { create, parse, status, revoke, reach, offer, helpArg, PREFIX };
