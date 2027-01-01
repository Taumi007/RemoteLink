'use strict';
// Bildschirm auf einen Fernseher schicken. Home Assistant (Restaurant Signage) gibt nur den Startbefehl
// weiter; das Bild holt sich der Fernseher direkt vom PC.
const { net: enet } = require('electron'); const nodeNet = require('net');
const A = require('./link'); const net = require('./net'); const store = require('./store'); const features = require('./features'); const devices = require('./devices');
const { Viewer } = require('./viewer'); const { CastSession } = require('./gcast'); const { AirplaySession } = require('./airplay'); const { AirSound } = require('./airsound'); const hap = require('./hap'); const sonos = require('./sonos');

const running = new Map(); // Fernseher-ID -> { target, ticket }
const plain = (a) => String(a || '').replace(/^::ffff:/, '');

function base() {
  const { haUrl } = store.settings(); if (!haUrl || !store.secret('haKey')) throw new Error('Bitte zuerst Home Assistant verbinden.');
  return new URL(haUrl);
}
async function api(path, body, cfg = { url: base(), key: store.secret('haKey') }) {
  let r;
  try {
    r = await enet.fetch(new URL(`/api/restaurant_signage/remotelink/${path}`, cfg.url).href, { method: body ? 'POST' : 'GET', headers: { 'X-RemoteLink-Key': cfg.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(10000) });
  } catch { throw new Error('Home Assistant antwortet nicht. Adresse und Netzwerk prüfen.'); }
  if (r.status === 401 || r.status === 403) throw new Error('Home Assistant nimmt den Schlüssel nicht an. In den Signage-Einstellungen einen neuen erzeugen.');
  if (r.status === 404) throw new Error('Diese Version von Restaurant Signage kennt RemoteLink noch nicht. Bitte dort aktualisieren.');
  const j = await r.json().catch(() => null); if (!r.ok || !j) throw new Error((j && j.message) || `Home Assistant meldet einen Fehler (${r.status}).`); return j;
}

async function configure({ url, key }) {
  let u; try { u = new URL(/^https?:\/\//i.test(url) ? url : `http://${url}`); } catch { throw new Error('Die Adresse ist ungültig.'); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) throw new Error('Die Adresse ist ungültig.');
  if (!u.port && u.protocol === 'http:' && !/^https?:\/\//i.test(url)) u.port = '8123';
  const k = String(key || '').trim() || store.secret('haKey'); if (!k) throw new Error('Bitte den Schlüssel aus den Signage-Einstellungen eintragen.');
  if (!store.canEncrypt()) throw new Error('Der Schlüssel kann auf diesem Gerät nicht sicher gespeichert werden.');
  await api('displays', null, { url: u, key: k }); store.setSettings({ haUrl: u.origin }); store.setSecret('haKey', k);
}
function forget() { store.setSettings({ haUrl: '' }); store.setSecret('haKey', ''); }

// Unter welcher Adresse ist dieser PC aus Sicht von Home Assistant erreichbar?
function ownAddress() {
  const u = base();
  return new Promise((res, rej) => {
    const s = nodeNet.connect({ host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), family: 4 }); s.setTimeout(5000, () => s.destroy(new Error('timeout')));
    s.once('connect', () => { const a = plain(s.localAddress); s.destroy(); res(a); }); s.once('error', () => rej(new Error('Home Assistant antwortet nicht. Adresse und Netzwerk prüfen.')));
  });
}
// Adresse dieses PCs im Netz, wenn kein Home Assistant verbunden ist. UDP-connect sendet nichts, es wählt nur den Netzanschluss.
function lanAddress() {
  return new Promise((res, rej) => { const u = require('dgram').createSocket('udp4'); const no = () => { u.close(); rej(new Error('Dieser PC ist gerade mit keinem Netzwerk verbunden.')); }; u.once('error', no); u.connect(9, '192.0.2.1', () => { const a = u.address().address; u.close(); res(a); }); });
}
const DEF = { wide: false, speaker: null, audio: 1, fps: 30, height: 1080, kbit: 8000 };
const options = (o) => {
  const c = { ...DEF, ...store.settings().cast }; if (!o) return c; const ok = { audio: [0, 1, 2], fps: [15, 30, 60], height: [720, 1080, 1440, 2160], kbit: [3000, 8000, 16000, 30000] };
  for (const k of Object.keys(ok)) if (ok[k].includes(o[k])) c[k] = o[k]; if (typeof o.wide === 'boolean') c.wide = o.wide; if (o.speaker === null) c.speaker = null; else if (o.speaker && o.speaker.id) c.speaker = { id: String(o.speaker.id), name: String(o.speaker.name || '') }; store.setSettings({ cast: c }); return c;
};
// Rückmeldung der Fernseher (Bilder je Sekunde, Verzögerung, Ton gesperrt)
async function status() {
  const out = {}; await Promise.all([...running].map(async ([d, x]) => { try { const r = await talk(x.target, { op: 'status', tickets: [x.ticket] }); if (r.stats && r.stats[0]) out[d] = r.stats[0]; } catch { /* alter Server oder PC aus */ } })); return out;
}
// Mehrere Fernseher können sich einen Lautsprecher teilen: erst mit dem letzten endet auch der Ton
const keys = (x) => [x.ticket, ...(x.audio && ![...running.values()].some((y) => y !== x && y.audio === x.audio) ? [x.audio] : [])];
const failed = new Map(); // Gerät -> warum die letzte Übertragung geendet hat
// --- Ton auf Sonos, den diese App selbst steuert (ohne Home Assistant) ---
const boxes = new Map(); // Ton-Ticket -> { ip, url, lost }
async function release(ticket) { const b = boxes.get(ticket); if (!b || [...running.values()].some((x) => x.audio === ticket)) return; boxes.delete(ticket); if (!boxes.size) { clearInterval(guard); guard = 0; } await sonos.stop(b.ip, b.url).catch(() => {}); }
// Endet das Bild am Fernseher selbst, erfährt die App das nur auf Nachfrage. Kurze Aussetzer (Neuladen) zählen nicht.
let guard = 0; let checking = false;
async function check() {
  if (checking) return; checking = true;
  try {
    for (const b of boxes.values()) if (Date.now() - b.at > 6 * 3600e3) { b.at = Date.now(); await sonos.renew(b.ip, b.url).catch(() => {}); }
    for (const [id, x] of [...running]) { const b = boxes.get(x.audio); if (!b || x.session) continue; const r = await talk(x.target, { op: 'status', tickets: [x.ticket] }).catch(() => ({})); x.lost = r.stats && r.stats[0] ? 0 : (x.lost || 0) + 1; if (x.lost >= 9 && running.get(id) === x) { running.delete(id); talk(x.target, { op: 'stop', tickets: [x.ticket, x.audio] }).catch(() => {}); await release(x.audio); } }
  } finally { checking = false; }
}
async function playBox(box, audio, wav, address, port, title) {
  const host = LOOP.test(address) ? await sonos.ownFor(box.ip) : address; if (nodeNet.isIP(host) !== 4) throw new Error('Der PC ist nur über IPv6 verbunden.'); const url = `http://${host}:${port}/audio/${audio}.${wav ? 'wav' : 'mp3'}`;
  await sonos.play(box.ip, url, `RemoteLink: ${title || 'PC'}`); boxes.set(audio, { ip: box.ip, url, at: Date.now() }); if (!guard) guard = setInterval(() => check().catch(() => {}), 5000);
}
// Selbst gefundene Lautsprecher; was Home Assistant schon meldet, steht nicht doppelt in der Liste
const ownBoxes = (l, ha, chosen) => l.filter((g) => !g.ips.some((ip) => ha.some((h) => h.ip === ip))).map((g) => ({ id: chosen && g.members.includes(chosen.id) ? chosen.id : g.id, name: g.name, ip: g.ip }));
const isDirect = (id) => /^(gc|ap):/.test(id);
// Fernseher aus Home Assistant und solche, die der PC selbst anspricht. Fällt eines aus, bleibt das andere benutzbar.
async function displaysNow() {
  const on = features.on('sonos'); const [h, d, z] = await Promise.all([state().configured ? fromHA().catch((e) => ({ displays: [], speakers: [], error: e.message })) : { displays: [], speakers: [] }, devices.list().catch(() => []), on ? sonos.list().catch(() => []) : []]);
  const own = d.filter((x) => KIND[x.kind]).map((x) => { const r = running.get(x.id); return { id: x.id, name: x.name, group: [KIND[x.kind], x.model].filter((t, i, l) => l.indexOf(t) === i).join(' · '), online: true, manual: !!x.manual, note: r ? '' : failed.get(x.id) || '', cast: r ? { title: r.title, since: r.since } : null }; });
  const speakers = [...h.speakers, ...ownBoxes(z, h.speakers, options().speaker)];
  if (h.error && !own.length) throw new Error(h.error); return { displays: [...h.displays, ...own], speakers, error: h.error || '', sonos: !on || speakers.length ? '' : 'Kein Sonos-Lautsprecher gefunden. Er muss eingeschaltet und im gleichen Netz sein, und in der Sonos-App muss unter „Datenschutz & Sicherheit“ UPnP eingeschaltet sein.' };
}
const KIND = { gc: 'Google Cast', ap: 'AirPlay' };
// --- AirPlay: Schlüssel dieses PCs, gekoppelte Fernseher, Protokoll für die Fehlersuche ---
let keysMem = null;
function airKeys() { if (!keysMem) { try { keysMem = JSON.parse(store.secret('airplay')); } catch { /* noch keine */ } if (!keysMem || !keysMem.me) keysMem = { me: hap.identity(), peers: {} }; } return keysMem; }
function pair(id, peer) { const k = airKeys(); if (peer) k.peers[id] = peer; else delete k.peers[id]; store.setSecret('airplay', JSON.stringify(k)); }
const logs = []; const log = (...a) => { logs.push(`${new Date().toISOString().slice(11, 23)} ${a.map((x) => (typeof x === 'object' ? JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? String(v) : v)) : String(x))).join(' ')}`); if (logs.length > 400) logs.splice(0, 100); };
const airLog = () => logs.join('\n');
const pins = new Map(); // Fernseher, die gerade eine PIN zeigen -> { session, args }
function dropPin(id) { const p = pins.get(id); if (!p) return; pins.delete(id); clearTimeout(p.timer); p.session.close(); }
async function airConnect(dev, args) {
  dropPin(dev.id); log(`--- ${dev.model} ${dev.host}:${dev.port}`); const session = new AirplaySession({ host: dev.host, port: dev.port, me: airKeys().me, peer: airKeys().peers[dev.id] || null, name: args.title || 'RemoteLink', log });
  try { if (!(await session.connect()).needPin) return session; } catch (e) { log('Fehler', e.message); session.close(); throw e; }
  pins.set(dev.id, { session, args, timer: setTimeout(() => dropPin(dev.id), 120000) }); return null;
}
async function pin(id, code) {
  const p = pins.get(id); if (!p || p.session.r.closed) { dropPin(id); throw new Error('Der Fernseher wartet nicht mehr auf die PIN. Bitte noch einmal auf „Zeigen“ klicken.'); } if (code === null) { dropPin(id); return null; }
  code = String(code).replace(/\D/g, ''); if (code.length < 4) throw new Error('Bitte die PIN vom Fernseher eintragen.');
  clearTimeout(p.timer); pins.delete(id); try { pair(id, await p.session.pin(code)); log('gekoppelt'); } catch (e) { log('Kopplung', e.message); p.session.close(); throw new Error(`${e.message} Klicke noch einmal auf „Zeigen“, dann erscheint eine neue PIN.`); }
  return startDirect(id, p.args, p.session);
}
async function fromHA() { const r = await api('displays'); return { displays: r.displays || [], speakers: features.on('sonos') ? (r.speakers || []).filter((s) => s && s.id && nodeNet.isIPv4(s.ip)) : [] }; }
const LOOP = /^(127\.|::1$)/;
async function talk(target, msg) {
  const r = target ? await A.open(target, 'cast') : await A.openLocal(store.settings().serverPort);
  try { r.f.writeJSON(msg); const a = await r.f.json(); if (!a.ok) throw new Error(a.error); return { ...a, address: plain(r.sock.remoteAddress) }; } finally { r.sock.destroy(); }
}

async function monitors() { const r = await A.openLocal(store.settings().serverPort); r.sock.destroy(); return r.info.monitors || []; }

async function begin(target, port, msg) {
  try { return await talk(target, msg); } catch (e) {
    if (e.code === 'closed' || e.code === 'protocol') throw new Error('Der Server auf dem PC ist zu alt für diese Funktion. Bitte dort aktualisieren.');
    if (e.code === 'ECONNREFUSED' && !target) throw new Error('Dafür muss die Freigabe unter „Dieser PC“ eingeschaltet sein.');
    throw new Error(target ? net.explain(e, { host: target.host, port, type: 'windows' }) : e.message);
  }
}

// Direkt vom PC aus: Diese App holt das Video wie ein Fernseher vom Server und reicht es an das Gerät weiter.
async function startDirect(id, args, air = null) {
  const { monitor, title, target } = args;
  const dev = (await devices.list()).find((d) => d.id === id); if (!dev) throw new Error('Das Gerät ist nicht mehr da.'); if (monitor === '*') throw new Error('Bitte einen einzelnen Monitor wählen. „Alle Monitore“ geht hier nicht.');
  const port = target ? target.port : store.settings().serverPort; const { speaker, ...o } = options(); const opts = { ...o, height: Math.min(o.height, 1080), fps: Math.min(o.fps, 30), kbit: Math.min(o.kbit, 10000) };
  if (running.has(id)) await stop(id); failed.delete(id); if (dev.kind === 'ap' && !air) { air = await airConnect(dev, args); if (!air) return { pin: { id, name: dev.name } }; }
  let t; let box = null; let note = '';
  try {
    if (speaker && features.on('sonos')) { box = sonos.find(await sonos.list(true), speaker.id); if (!box && state().configured) { const h = (await fromHA().catch(() => ({ speakers: [] }))).speakers.find((s) => s.id === speaker.id); box = h && await sonos.at(h.ip); } if (!box) note = `Sonos „${speaker.name}“ ist gerade nicht erreichbar. Der Ton läuft am Fernseher.`; }
    const ask = (b) => begin(target, port, { op: 'start', count: 1, monitor: monitor || '', opts: b ? { ...opts, audio: 2, speaker: true, wav: true } : opts, ...(b ? { speaker: b.ip } : {}) }); t = await ask(box);
    if (box) try { await playBox(box, t.audio, t.wav, t.address, port, title); } catch (e) { note = `Der Ton auf „${box.name}“ startet nicht: ${e.message} Er läuft am Fernseher.`; box = null; await talk(target, { op: 'stop', tickets: [...t.tickets, t.audio] }).catch(() => {}); t = await ask(null); }
  } catch (e) { if (air) air.close(); throw e; } if (box) opts.audio = 0; let snd = null; const revoke = async () => { if (t.audio) await release(t.audio); await talk(target, { op: 'stop', tickets: t.audio ? [...t.tickets, t.audio] : t.tickets }).catch(() => {}); }; let viewer; let session;
  try {
    viewer = new Viewer(`http://${LOOP.test(t.address) ? '127.0.0.1' : t.address}:${port}/cast/${t.tickets[0]}`, opts.audio !== 0);
    const c = await new Promise((res, rej) => { const k = setTimeout(() => rej(new Error('Der PC liefert kein Video. Ist er gesperrt oder RemoteLink dort nicht installiert?')), 25000); viewer.once('config', (x) => { clearTimeout(k); res(x); }); viewer.once('end', (x) => { clearTimeout(k); rej(new Error(x || 'Der PC hat die Übertragung beendet.')); }); });
    if (air) { session = air; if (opts.audio !== 0) { snd = new AirSound(viewer); } await air.open(viewer, { fps: opts.fps, sound: snd && snd.source() }); } else { session = new CastSession({ host: dev.host, port: dev.port, viewer, fps: opts.fps, kbit: opts.kbit, width: c.width, height: c.height }); await session.open(); }
  } catch (e) { if (air) { log('Fehler', e.message); air.close(); } if (snd) snd.close(); if (viewer) viewer.close(); await revoke(); throw e; }
  const x = { target, ticket: t.tickets[0], audio: t.audio, session, title, since: Date.now() }; running.set(id, x);
  const done = (why) => { if (snd) snd.close(); if (air) log('Ende', why); if (running.get(id) === x) running.delete(id); if (why) failed.set(id, why); revoke(); }; if (session.over) done('Der Fernseher hat die Übertragung beendet.'); else session.on('end', done);
  return { note };
}
// Beim Beenden der App: Direkte Übertragungen enden, ihr Lautsprecher bekommt vorher seinen alten Zustand zurück
async function closeAll() { const l = [...running].filter(([, x]) => x.session); for (const [id] of l) running.delete(id); await Promise.all(l.map(([, x]) => (x.audio ? release(x.audio) : null))); for (const [, x] of l) x.session.close(); }

// target = null: dieser PC
async function start({ displays, monitor, title, target = null }) {
  if (!Array.isArray(displays) || !displays.length) throw new Error('Bitte einen Fernseher auswählen.');
  const direct = displays.filter(isDirect); displays = displays.filter((d) => !isDirect(d));
  if (direct.length) { const r = await Promise.all(direct.map((d) => startDirect(d, { monitor, title, target }))); if (!displays.length) return { failed: 0, note: r[0].note, pin: r.map((x) => x.pin).find(Boolean) }; }
  const port = target ? target.port : store.settings().serverPort;
  const { speaker, ...opts } = options(); let box = null; let own = false; let note = '';
  if (speaker && features.on('sonos')) { box = sonos.find(await sonos.list(true), speaker.id); own = !!box; if (!box) { box = (await fromHA()).speakers.find((s) => s.id === speaker.id); const z = box && await sonos.at(box.ip); if (z) { box = z; own = true; } } if (!box) note = `Sonos „${speaker.name}“ ist gerade nicht erreichbar. Der Ton läuft am Fernseher.`; else Object.assign(opts, { audio: 2, speaker: true, ...(own ? { wav: true } : {}) }); }
  const t = await begin(target, port, { op: 'start', count: displays.length, monitor: monitor || '', opts, ...(box ? { speaker: box.ip } : {}) });
  const revoke = (l) => talk(target, { op: 'stop', tickets: l }).catch(() => {});
  try {
    const host = LOOP.test(t.address) ? await ownAddress() : t.address;
    if (nodeNet.isIP(host) !== 4) throw new Error('Der PC ist nur über IPv6 verbunden. Bitte in der Verbindung seine IPv4-Adresse eintragen.');
    const r = await api('cast', { title, casts: displays.map((d, i) => ({ display: d, url: `http://${host}:${port}/cast/${t.tickets[i]}` })), ...(t.audio && !own ? { audio: { speaker: box.id, url: `http://${host}:${port}/audio/${t.audio}.mp3`, format: 'mp3' } } : {}) });
    const failed = []; const replaced = [];
    displays.forEach((d, i) => { const x = (r.results || []).find((y) => y.display === d); if (x && x.delivered) { const old = running.get(d); if (old) { const k = keys(old); replaced.push(old.audio); talk(old.target, { op: 'stop', tickets: k }).catch(() => {}); } running.set(d, { target, ticket: t.tickets[i], audio: t.audio }); } else failed.push(t.tickets[i]); });
    if (failed.length) await revoke(failed);
    if (failed.length === displays.length) throw new Error('Der Fernseher ist gerade nicht erreichbar. Ist er eingeschaltet?');
    if (own) try { await playBox(box, t.audio, t.wav, t.address, port, title); } catch (e) { note = `Der Ton auf „${box.name}“ startet nicht: ${e.message}`; await revoke([t.audio]); }
    else if (box && !(r.audio && r.audio.delivered)) { note = `Der Ton auf „${box.name}“ startet nicht${r.audio && r.audio.message ? `: ${r.audio.message}` : '. Unterstützt deine Signage-Version schon Sonos?'}`; if (t.audio) await revoke([t.audio]); }
    for (const a of replaced) await release(a); return { failed: failed.length, note };
  } catch (e) { if (![...running.values()].some((x) => t.tickets.includes(x.ticket))) await revoke(t.audio ? [...t.tickets, t.audio] : t.tickets); throw e; }
}
// Link zum Öffnen in einem beliebigen Browser im Netz. Er gehört dem ersten Gerät, das ihn öffnet.
const links = [];
async function link({ monitor, target = null }) {
  const port = target ? target.port : store.settings().serverPort; const { speaker, ...opts } = options();
  const t = await begin(target, port, { op: 'start', count: 1, monitor: monitor || '', opts, link: true }); links.push({ target, ticket: t.tickets[0] });
  try {
    const host = !LOOP.test(t.address) ? t.address : state().configured ? await ownAddress().catch(lanAddress) : await lanAddress();
    if (nodeNet.isIP(host) !== 4) throw new Error('Der PC ist nur über IPv6 verbunden. Bitte in der Verbindung seine IPv4-Adresse eintragen.');
    return `http://${host}:${port}/cast/${t.tickets[0]}`;
  } catch (e) { await stopLinks(); throw e; }
}
async function stopLinks() { const l = links.splice(0); await Promise.all(l.map((x) => talk(x.target, { op: 'stop', tickets: [x.ticket] }).catch(() => {}))); return l.length; }
async function stop(display) {
  const x = running.get(display); running.delete(display); failed.delete(display);
  if (x && x.audio) await release(x.audio); if (x && x.session) x.session.close(); if (isDirect(display)) { if (x) await talk(x.target, { op: 'stop', tickets: keys(x) }).catch(() => {}); return; }
  // Zuerst am PC sperren: Das wirkt auch, wenn Home Assistant nicht antwortet
  if (x) await talk(x.target, { op: 'stop', tickets: keys(x) }).catch(() => {});
  await api('stop', { displays: [display] });
}
const state = () => ({ url: store.settings().haUrl || '', options: options(), configured: !!(store.settings().haUrl && store.secret('haKey')) });
module.exports = { closeAll, pin, airLog, busy: () => [...running.values()].some((x) => x.session) || boxes.size > 0, direct: () => [...running.values()].some((x) => x.session), addDevice: devices.add, removeDevice: devices.remove, state, configure, forget, displays: displaysNow, monitors, start, stop, link, stopLinks, status, options };
