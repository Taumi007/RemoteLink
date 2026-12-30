'use strict';
// Fernseher im Netz finden (Google Cast, AirPlay). Gefragt wird von einem eigenen Port aus auf jedem Netzanschluss:
// Die Antworten kommen dann direkt zurück und bleiben nicht an der Windows-Firewall hängen.
const dgram = require('dgram'); const os = require('os'); const http = require('http'); const nodeNet = require('net'); const dns = require('dns-packet');
const store = require('./store');
const seen = new Map(); // ID -> { id, kind, name, model, host, port, at }
const KINDS = { '_googlecast._tcp.local': 'gc', '_airplay._tcp.local': 'ap' };

const txt = (d) => Object.fromEntries([].concat(d || []).map((b) => { const s = b.toString(); const i = s.indexOf('='); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; }));
// Merkmale stehen als "0xUNTEN,0xOBEN"; Bit 7: nimmt Bildschirme an (Lautsprecher tun das nicht)
const screenBit = (f) => (parseInt(String(f || '').split(',')[0], 16) >>> 7 & 1) === 1;
function parse(b, from) {
  const p = dns.decode(b); const all = [...p.answers, ...p.additionals]; const out = [];
  for (const a of all) {
    const kind = a.type === 'PTR' && KINDS[String(a.name).toLowerCase()]; if (!kind) continue; const srv = all.find((x) => x.type === 'SRV' && x.name === a.data); const t = txt(all.find((x) => x.type === 'TXT' && x.name === a.data)?.data);
    const ip = srv && all.find((x) => x.type === 'A' && x.name === srv.data.target); const host = ip ? ip.data : from; if (!nodeNet.isIPv4(host)) continue; const label = String(a.data).slice(0, -(a.name.length + 1));
    if (kind === 'gc') { if (!(Number(t.ca) & 1)) continue; out.push({ id: `gc:${t.id || host}`, kind, name: (t.fn || label).slice(0, 60), model: (t.md || 'Google Cast').slice(0, 40), host, port: srv ? srv.data.port : 8009 }); } // Bit 0: kann Bild
    else { if (!screenBit(t.features || t.ft)) continue; out.push({ id: `ap:${(t.deviceid || host).replace(/:/g, '').toLowerCase()}`, kind, name: label.slice(0, 60), model: (t.model || 'AirPlay').slice(0, 40), maker: (t.manufacturer || '').slice(0, 40), features: t.features || t.ft || '', pk: t.pk || '', flags: t.flags || '', host, port: srv ? srv.data.port : 7000 }); }
  }
  return out;
}
function scan(ms = 1200) {
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && (!i.internal || process.env.REMOTELINK_TEST_MDNS)).map((i) => i.address); const socks = [];
  const q = dns.encode({ type: 'query', id: 0, questions: Object.keys(KINDS).map((name) => ({ type: 'PTR', name })) }); const to = Number(process.env.REMOTELINK_TEST_MDNS) || 5353;
  for (const ip of ips) {
    const s = dgram.createSocket('udp4'); socks.push(s); s.on('error', () => {}); s.on('message', (b, r) => { try { for (const d of parse(b, r.address)) seen.set(d.id, { ...d, at: Date.now() }); } catch { /* fremdes Paket */ } });
    s.bind(0, ip, () => { try { s.setMulticastInterface(ip); s.setMulticastTTL(255); } catch { /* Anschluss ist weg */ } const send = () => { try { s.send(q, to, '224.0.0.251', () => {}); } catch { /* zu */ } }; send(); setTimeout(send, 400); });
  }
  return new Promise((res) => setTimeout(() => { for (const s of socks) try { s.close(); } catch { /* zu */ } res(); }, ms));
}
let running = null; let last = 0;
async function list() {
  if (!running && Date.now() - last > 8000) running = scan().finally(() => { running = null; last = Date.now(); }); if (running && !seen.size) await running;
  for (const [k, d] of seen) if (Date.now() - d.at > 180000) seen.delete(k);
  const l = [...seen.values()]; for (const m of store.settings().castHosts || []) if (!l.some((d) => d.host === m.host && d.kind === 'gc')) l.push({ ...m, id: `gc:${m.host}`, kind: 'gc', port: 8009, manual: true });
  return l.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
// Gerät in einem anderen Netzbereich von Hand eintragen
async function add(host) {
  host = String(host || '').trim(); if (!nodeNet.isIPv4(host)) throw new Error('Bitte eine IP-Adresse wie 192.168.1.20 eintragen.');
  const ok = await new Promise((r) => { const s = nodeNet.connect({ host, port: 8009, timeout: 3000 }, () => { s.destroy(); r(true); }); s.on('error', () => r(false)); s.on('timeout', () => { s.destroy(); r(false); }); }); if (!ok) throw new Error('Unter dieser Adresse antwortet kein Gerät mit Google Cast.');
  const info = await new Promise((r) => { const q = http.get({ host, port: 8008, path: '/setup/eureka_info?params=name', timeout: 3000 }, (s) => { let b = ''; s.on('data', (d) => { if (b.length < 1e5) b += d; }); s.on('end', () => { try { r(JSON.parse(b)); } catch { r({}); } }); }); q.on('error', () => r({})); q.on('timeout', () => q.destroy()); });
  store.setSettings({ castHosts: [...(store.settings().castHosts || []).filter((m) => m.host !== host), { host, name: String(info.name || host).slice(0, 60), model: 'Google Cast' }] });
}
const remove = (id) => store.setSettings({ castHosts: (store.settings().castHosts || []).filter((m) => `gc:${m.host}` !== id) });
module.exports = { list, add, remove, parse };
