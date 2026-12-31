'use strict';
// Sonos direkt im eigenen Netz: finden, einen Tonstrom abspielen, danach den vorherigen Zustand wiederherstellen.
// Gesprochen wird die örtliche Steuerung der Lautsprecher (UPnP, Port 1400), ohne Konto und ohne Internet.
const dgram = require('dgram'); const os = require('os'); const http = require('http'); const net = require('net'); const dns = require('dns-packet');
const TEST = Number(process.env.REMOTELINK_TEST_MDNS) || 0; const PORT = 1400;
const lan = (ip) => net.isIPv4(ip) && (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || !!TEST && ip.startsWith('127.'));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const unesc = (s) => String(s).replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, d, x) => (d || x ? String.fromCodePoint(Math.min(0x10ffff, d ? Number(d) : parseInt(x, 16))) : { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }[m.toLowerCase()]));
const tag = (x, n) => { const m = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`).exec(x); return m ? unesc(m[1]) : ''; };
const attr = (x, n) => { const m = new RegExp(`\\s${n}="([^"]*)"`).exec(x); return m ? unesc(m[1]) : ''; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SVC = { AVTransport: '/MediaRenderer/AVTransport/Control', ZoneGroupTopology: '/ZoneGroupTopology/Control' };
function soap(ip, svc, action, args = {}) {
  const type = `urn:schemas-upnp-org:service:${svc}:1`; const a = { ...(svc === 'AVTransport' ? { InstanceID: 0 } : {}), ...args };
  const body = Buffer.from(`<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}">${Object.entries(a).map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`);
  return new Promise((res, rej) => {
    const q = http.request({ host: ip, port: PORT, path: SVC[svc], method: 'POST', headers: { 'Content-Type': 'text/xml; charset="utf-8"', 'Content-Length': body.length, SOAPACTION: `"${type}#${action}"`, Connection: 'close' } }, (r) => {
      const l = []; let n = 0; r.on('data', (d) => { n += d.length; if (n > 2e6) q.destroy(new Error('zu groß')); else l.push(d); }); r.on('error', rej);
      r.on('end', () => { const t = Buffer.concat(l).toString(); if (r.statusCode === 200) { res(t); return; } const code = tag(t, 'errorCode'); rej(Object.assign(new Error(code ? `Sonos meldet Fehler ${code}.` : 'Der Lautsprecher lehnt die Steuerung ab. Ist in der Sonos-App unter „Datenschutz & Sicherheit“ UPnP eingeschaltet?'), { code })); });
    });
    const t = setTimeout(() => q.destroy(new Error('timeout')), 5000); q.on('close', () => clearTimeout(t)); q.on('error', () => rej(new Error('Der Lautsprecher antwortet nicht.'))); q.end(body);
  });
}
// Gruppen aus der Übersicht, die jeder Lautsprecher über das ganze System hat. Unsichtbare (Stereopaar, Subwoofer) zählen nicht als Raum.
function groups(xml) {
  const out = [];
  for (const [g, head] of xml.matchAll(/<ZoneGroup(\s[^>]*)>[\s\S]*?<\/ZoneGroup>/g)) {
    const all = [...g.matchAll(/<ZoneGroupMember\s[^>]*>/g)].map(([m]) => ({ id: attr(m, 'UUID'), name: attr(m, 'ZoneName').slice(0, 60), ip: (/^http:\/\/([\d.]+):1400\//.exec(attr(m, 'Location')) || [])[1] || '', hidden: attr(m, 'Invisible') === '1' })).filter((m) => m.id);
    const c = all.find((m) => m.id === attr(head, 'Coordinator')); if (!c || !lan(c.ip)) continue; const vis = all.filter((m) => !m.hidden); if (!vis.length) continue;
    const names = [...new Set([c, ...vis].filter((m) => !m.hidden).map((m) => m.name))];
    out.push({ id: `sonos:${c.id}`, name: names.length > 3 ? `${names.slice(0, 2).join(' + ')} + ${names.length - 2} weitere` : names.join(' + '), ip: c.ip, members: all.map((m) => `sonos:${m.id}`), ips: all.map((m) => m.ip) });
  }
  return out;
}
// Gefragt wird auf beiden üblichen Wegen: SSDP (alle Geräte) und mDNS (neuere)
function scan(ms = 1200) {
  const found = new Set(); const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && (!i.internal || TEST)).map((i) => i.address); const socks = [];
  const ssdp = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n'); const mdns = dns.encode({ type: 'query', id: 0, questions: [{ type: 'PTR', name: '_sonos._tcp.local' }] });
  for (const ip of ips) {
    const s = dgram.createSocket('udp4'); socks.push(s); s.on('error', () => {});
    s.on('message', (b, r) => { if (!lan(r.address)) return; if (b.subarray(0, 5).toString() === 'HTTP/') { if (/ZonePlayer/i.test(b.toString())) found.add(r.address); return; } try { if (dns.decode(b).answers.some((a) => a.type === 'PTR' && String(a.name).toLowerCase() === '_sonos._tcp.local')) found.add(r.address); } catch { /* fremdes Paket */ } });
    s.bind(0, ip, () => { try { s.setMulticastInterface(ip); s.setMulticastTTL(4); } catch { /* Anschluss ist weg */ } const send = () => { try { s.send(ssdp, TEST ? TEST + 1 : 1900, '239.255.255.250', () => {}); s.send(mdns, TEST || 5353, '224.0.0.251', () => {}); } catch { /* zu */ } }; send(); setTimeout(send, 400); });
  }
  return new Promise((res) => setTimeout(() => { for (const s of socks) try { s.close(); } catch { /* zu */ } res([...found]); }, ms));
}
let cache = []; let last = 0; let busy = null; let known = [];
async function refresh() {
  const hit = await scan(); const todo = [...new Set([...hit, ...known])]; const out = []; const seen = new Set(); const alive = new Set(hit);
  // Eine Antwort beschreibt das ganze System; weitere fragen wir nur, wenn sie darin fehlen (getrennte S1- und S2-Systeme)
  while (todo.length) { const ip = todo.shift(); if (seen.has(ip)) continue; seen.add(ip); try { for (const g of groups(tag(await soap(ip, 'ZoneGroupTopology', 'GetZoneGroupState'), 'ZoneGroupState'))) { if (!out.some((x) => x.id === g.id)) out.push(g); for (const x of g.ips) { seen.add(x); if (x) alive.add(x); } } } catch { alive.delete(ip); } }
  known = [...alive].slice(0, 32); cache = out.sort((a, b) => a.name.localeCompare(b.name, 'de')); last = Date.now();
}
// Nach dem ersten Mal antwortet die Liste sofort und erneuert sich im Hintergrund
async function list(fresh = false) { if (!busy && (fresh || Date.now() - last > 15000)) busy = refresh().catch(() => {}).finally(() => { busy = null; }); if (busy && (fresh || !last)) await busy; return cache; }
// Ein Lautsprecher, den nur Home Assistant kennt: direkt ansprechen, falls er von hier aus erreichbar ist
async function at(ip) { const hit = (l) => l.find((g) => g.ips.includes(ip)); if (hit(cache)) return hit(cache); if (!lan(ip)) return null; try { return hit(groups(tag(await soap(ip, 'ZoneGroupTopology', 'GetZoneGroupState'), 'ZoneGroupState'))) || null; } catch { return null; } }
// Eine WAV-Datei kann höchstens gut sechs Stunden lang sein: vorher neu ansetzen, sofern der Ton noch läuft
async function renew(ip, url) { const e = before.get(ip); if (!e || e.uri !== uriOf(url) || (await media(ip)).uri !== e.uri || (await mode(ip)) !== 'PLAYING') return; await soap(ip, 'AVTransport', 'Stop').catch(() => {}); await soap(ip, 'AVTransport', 'Play', { Speed: 1 }); }
const find = (l, id) => l.find((g) => g.id === id || g.members.includes(id));

// Unter welcher Adresse sieht der Lautsprecher diesen PC?
const ownFor = (ip) => new Promise((res, rej) => { const s = net.connect({ host: ip, port: PORT, family: 4 }); s.setTimeout(4000, () => s.destroy(new Error('timeout'))); s.once('connect', () => { const a = s.localAddress; s.destroy(); res(a); }); s.once('error', () => rej(new Error('Der Lautsprecher antwortet nicht.'))); });

const OURS = /^(x-rincon-mp3radio|http):\/\/[^/]+\/audio\/[\w-]{43}\.(mp3|wav)$/;
// WAV läuft als gewöhnliche Datei. Als Internetradio (MP3) würde der Lautsprecher erst mehrere Sekunden sammeln.
const uriOf = (url) => (url.endsWith('.wav') ? url : url.replace(/^http:/, 'x-rincon-mp3radio:'));
const metaWav = (title, url) => `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"><item id="-1" parentID="-1" restricted="true"><dc:title>${esc(title)}</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class><res protocolInfo="http-get:*:audio/wav:*">${esc(url)}</res></item></DIDL-Lite>`;
const metaMp3 = (title) => `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"><item id="R:0/0/0" parentID="R:0/0" restricted="true"><dc:title>${esc(title)}</dc:title><upnp:class>object.item.audioItem.audioBroadcast</upnp:class><desc id="cdudn" nameSpace="urn:schemas-rinconnetworks-com:metadata-1-0/">SA_RINCON65031_</desc></item></DIDL-Lite>`;
const before = new Map(); // Adresse -> { uri, prev }: was gerade von uns läuft und was vorher war
const media = async (ip) => { const x = await soap(ip, 'AVTransport', 'GetMediaInfo'); return { uri: tag(x, 'CurrentURI'), meta: tag(x, 'CurrentURIMetaData') }; };
const mode = async (ip) => tag(await soap(ip, 'AVTransport', 'GetTransportInfo'), 'CurrentTransportState');
async function snapshot(ip) {
  const [m, state, p] = await Promise.all([media(ip), mode(ip), soap(ip, 'AVTransport', 'GetPositionInfo')]); if (!m.uri || OURS.test(m.uri)) return null;
  return { ...m, state, track: Number(tag(p, 'Track')) || 0, time: tag(p, 'RelTime') };
}
async function restore(ip, prev) {
  if (!prev) return; await soap(ip, 'AVTransport', 'SetAVTransportURI', { CurrentURI: prev.uri, CurrentURIMetaData: prev.meta });
  if (prev.uri.startsWith('x-rincon-queue:')) { if (prev.track > 0) await soap(ip, 'AVTransport', 'Seek', { Unit: 'TRACK_NR', Target: prev.track }).catch(() => {}); if (/^\d+:\d\d:\d\d$/.test(prev.time)) await soap(ip, 'AVTransport', 'Seek', { Unit: 'REL_TIME', Target: prev.time }).catch(() => {}); }
  if (['PLAYING', 'TRANSITIONING'].includes(prev.state)) await soap(ip, 'AVTransport', 'Play', { Speed: 1 });
}
async function play(ip, url, title) {
  const old = before.get(ip); const now = await media(ip); const prev = old && now.uri === old.uri ? old.prev : await snapshot(ip); const e = { uri: uriOf(url), prev }; before.set(ip, e);
  try {
    await soap(ip, 'AVTransport', 'SetAVTransportURI', { CurrentURI: e.uri, CurrentURIMetaData: url.endsWith('.wav') ? metaWav(title, url) : metaMp3(title) }); await soap(ip, 'AVTransport', 'Play', { Speed: 1 });
    // Der Lautsprecher holt den Ton selbst ab. Kommt er nicht an den PC heran, bleibt er kurz danach stehen.
    for (let i = 0; i < 16; i++) { await sleep(500); const m = await mode(ip); if (m === 'PLAYING') return; if (m === 'STOPPED' && i > 1) break; } throw new Error('Der Lautsprecher bekommt keinen Ton vom PC. Er muss ihn auf Port 5980 erreichen können.');
  } catch (x) { await stop(ip, url).catch(() => {}); throw x; }
}
// Beenden. Hat inzwischen jemand etwas anderes eingeschaltet, bleibt das unberührt.
async function stop(ip, url) {
  const e = before.get(ip); if (!e || e.uri !== uriOf(url)) return; before.delete(ip);
  if ((await media(ip)).uri !== e.uri) return; await soap(ip, 'AVTransport', 'Stop').catch(() => {}); await restore(ip, e.prev);
}
module.exports = { list, find, at, renew, play, stop, ownFor, groups };
