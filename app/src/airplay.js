'use strict';
// Bildschirm per AirPlay 2 spiegeln (Samsung, LG, Sony, Apple TV): Kopplung mit PIN, Steuerung über verschlüsseltes RTSP,
// Bild als H.264 über TCP, Ton als ALAC über UDP. Geräte, die auf Apples Kopierschutz (FairPlay) bestehen, gehen nicht.
const net = require('net'); const dgram = require('dgram'); const crypto = require('crypto'); const { EventEmitter } = require('events');
const hap = require('./hap'); const plist = require('./bplist');
const LATENCY = 250; const HOLD = 100; const SPF = 352; const RATE = 44100; const AGENT = 'AirPlay/935.7.1'; const ROOT = 'application/x-apple-binary-plist';
// Uhr seit Programmstart; der Fernseher gleicht sich über NTP daran ab
const now = () => performance.now(); const fixed = (ms) => (BigInt(Math.floor(ms / 1000)) << 32n) | BigInt(Math.floor(ms % 1000 / 1000 * 2 ** 32)); const ntp = (ms) => fixed(ms) + (2208988800n << 32n);

class Rtsp extends EventEmitter {
  constructor(host, port) {
    super(); this.seq = 0; this.wait = []; this.buf = Buffer.alloc(0); this.cipher = null; this.closed = false; this.sock = net.connect({ host, port }); this.sock.setNoDelay(true); this.sock.setKeepAlive(true, 5000);
    this.ready = new Promise((res, rej) => { this.sock.once('connect', res); this.sock.once('close', () => rej(new Error('Der Fernseher antwortet nicht. Ist er eingeschaltet?'))); }); this.ready.catch(() => {}); this.sock.setTimeout(8000, () => { if (this.sock.connecting) this.sock.destroy(); });
    this.sock.on('error', () => {}); this.sock.on('data', (d) => { try { this.data(d); } catch { this.sock.destroy(); } });
    this.sock.on('close', () => { this.closed = true; for (const w of this.wait.splice(0)) w.rej(new Error('Der Fernseher hat die Verbindung getrennt.')); this.emit('close'); });
  }
  data(d) { this.buf = Buffer.concat([this.buf, this.cipher ? this.cipher.open(d) : d]); for (let m; (m = parse(this.buf));) { this.buf = this.buf.subarray(m.size); const w = this.wait.shift(); if (w) w.res(m); } if (this.buf.length > 1 << 21) throw new Error('zu groß'); }
  send(method, uri, body, headers = {}, type = ROOT, ms = 10000) {
    if (this.closed) return Promise.reject(new Error('Der Fernseher hat die Verbindung getrennt.')); const b = body || Buffer.alloc(0); const h = { CSeq: ++this.seq, 'User-Agent': AGENT, ...headers, ...(b.length ? { 'Content-Type': type } : {}), 'Content-Length': b.length };
    const raw = Buffer.concat([Buffer.from(`${method} ${uri} RTSP/1.0\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`), b]); this.sock.write(this.cipher ? this.cipher.seal(raw) : raw);
    return new Promise((res, rej) => { const t = setTimeout(() => { rej(new Error('Der Fernseher antwortet nicht.')); this.sock.destroy(); }, ms); const f = (g) => (x) => { clearTimeout(t); g(x); }; this.wait.push({ res: f(res), rej: f(rej) }); });
  }
  async call(what, ...a) { const r = await this.send(...a); if (r.status !== 200) { const e = new Error(`${what}: Der Fernseher lehnt ab (${r.status}).`); e.status = r.status; throw e; } return r; }
  encrypt(secret) { this.cipher = new hap.Cipher(hap.hkdf(secret, 'Control-Salt', 'Control-Write-Encryption-Key'), hap.hkdf(secret, 'Control-Salt', 'Control-Read-Encryption-Key')); }
}
function parse(b) {
  const e = b.indexOf('\r\n\r\n'); if (e < 0) return null; const [first, ...l] = b.toString('latin1', 0, e).split('\r\n'); const h = Object.fromEntries(l.map((x) => { const i = x.indexOf(':'); return [x.slice(0, i).trim().toLowerCase(), x.slice(i + 1).trim()]; }));
  const n = Number(h['content-length'] || 0); if (!(n >= 0 && n < 1 << 20)) throw new Error('zu groß'); if (b.length < e + 4 + n) return null; return { first, status: Number(first.split(' ')[1]), h, body: b.subarray(e + 4, e + 4 + n), size: e + 4 + n };
}

// Was das Gerät kann. Die Merkmale stehen als Bitfeld in /info
function describe(i) {
  const f = BigInt.asUintN(64, BigInt(i.features ?? 0)); const has = (b) => (f >> BigInt(b) & 1n) === 1n; const s = Number(i.statusFlags || 0); const d = (i.displays || [])[0] || {};
  return { name: i.name, model: i.model, version: i.sourceVersion, screen: has(7), fairplay: has(14), hap: [38, 43, 46, 48].some(has), ownHap: [38, 43, 46, 48].some(has) && !has(26) && !has(51), transient: has(43) || has(48), pin: (s & 0x200) !== 0, password: (s & 0x80) !== 0, streams: has(59), width: d.widthPixels || d.width, height: d.heightPixels || d.height };
}

// ALAC-Rahmen ohne Kompression: Kopf, Werte im Wechsel links/rechts, Endmarke
function alac(pcm) { // pcm: Int16Array mit 2 * SPF Werten
  const out = Buffer.alloc(3 + pcm.length * 2 + 1); let acc = 0; let bits = 0; let o = 0; const put = (v, n) => { acc = acc * 2 ** n + v; bits += n; while (bits >= 8) { const s = 2 ** (bits - 8); const x = Math.floor(acc / s); out[o++] = x; acc -= x * s; bits -= 8; } };
  put(1, 3); put(0, 4); put(0, 12); put(0, 1); put(0, 2); put(1, 1); for (const s of pcm) put(s & 0xffff, 16); put(7, 3); if (bits) put(0, 8 - bits); return out.subarray(0, o);
}

class Sound {
  constructor(s, data, ctrl, ports, host, key) {
    Object.assign(this, { s, data, ctrl, ports, host, key, seq: crypto.randomInt(65536), base: crypto.randomInt(2 ** 31), n: 0, sent: new Map(), ring: new Int16Array(RATE * 2 * 2), pos: -1, resent: 0, packets: 0 });
    this.first = Math.floor(now() / 1000 * RATE); ctrl.on('message', (b, r) => { if (r.address === host) this.control(b, r); }); this.sync(true); this.timers = [setInterval(() => this.tick(), 4), setInterval(() => this.sync(false), 1000)];
  }
  // pcm: 44,1 kHz stereo; at: Zeitpunkt der Aufnahme auf unserer Uhr
  add(pcm, at) {
    const want = Math.round(at / 1000 * RATE); if (this.pos < 0 || Math.abs(want - this.pos) > RATE * 0.04) this.pos = want; const len = this.ring.length;
    for (let i = 0; i < pcm.length; i++) this.ring[(this.pos * 2 + i) % len] = pcm[i]; this.pos += pcm.length / 2;
  }
  tick() {
    const due = (now() - HOLD) / 1000 * RATE;
    if (due - (this.first + this.n * SPF) > RATE / 2) { this.n = Math.floor((due - this.first) / SPF); this.sync(true); }
    while (this.first + (this.n + 1) * SPF <= due) {
      const from = this.first + this.n * SPF; const pcm = new Int16Array(SPF * 2); const len = this.ring.length; for (let i = 0; i < pcm.length; i++) { const k = (from * 2 + i) % len; pcm[i] = this.ring[k]; this.ring[k] = 0; } // Gelesenes leeren: Lücken werden so zu Stille
      const h = Buffer.alloc(12); h[0] = 0x80; h[1] = 0x60; h.writeUInt16BE(this.seq, 2); h.writeUInt32BE((this.base + this.n * SPF) % 2 ** 32, 4); const c = Buffer.alloc(8); c.writeBigUInt64LE(BigInt(this.n));
      const p = Buffer.concat([h, hap.seal(this.key, this.n, alac(pcm), h.subarray(4)), c]); this.sent.set(this.seq, p); this.sent.delete((this.seq - 512) & 0xffff);
      // Jedes Paket geht dreimal hinaus (redundantAudio 2), so überstehen es auch schlechte WLANs
      for (const b of [2, 1, 0]) { const x = this.sent.get((this.seq - b) & 0xffff); if (x) this.data.send(x, this.ports.data, this.host, () => {}); } this.seq = (this.seq + 1) & 0xffff; this.n++; this.packets++;
    }
  }
  sync(first) { const t = now(); const play = Math.round(t / 1000 * RATE) - this.first - Math.round(LATENCY / 1000 * RATE); const rtp = (((this.base + play) % 2 ** 32) + 2 ** 32) % 2 ** 32; const b = Buffer.alloc(20); b[0] = first ? 0x90 : 0x80; b[1] = 0xd4; b.writeUInt16BE(4, 2); b.writeUInt32BE(rtp, 4); b.writeBigUInt64BE(ntp(t), 8); b.writeUInt32BE(rtp, 16); this.ctrl.send(b, this.ports.control, this.host, () => {}); }
  control(b, r) {
    if (b.length < 8 || (b[1] & 127) !== 0x55) return; let q = b.readUInt16BE(4);
    for (let n = Math.min(b.readUInt16BE(6), 512); n > 0; n--, q = (q + 1) & 0xffff) { const p = this.sent.get(q); const h = Buffer.from([0x80, 0xd6, b[2], b[3]]); if (!p) { const x = Buffer.alloc(4); x.writeUInt16BE(q); this.ctrl.send(Buffer.concat([h, x]), r.port, r.address, () => {}); return; } this.resent++; this.ctrl.send(Buffer.concat([h, p]), r.port, r.address, () => {}); }
  }
  close() { this.timers.forEach(clearInterval); }
}

// Drei aufeinanderfolgende UDP-Ports (Zeit, Steuerung, Ton)
async function ports3() {
  for (let i = 0; i < 30; i++) {
    const l = []; let base = 0; try { for (let k = 0; k < 3; k++) { const s = dgram.createSocket('udp4'); l.push(s); await new Promise((res, rej) => { s.once('error', rej); s.bind(base ? base + k : 0, () => { s.removeListener('error', rej); s.on('error', () => {}); res(); }); }); if (!k) base = s.address().port; } return l; } catch { l.forEach((s) => { try { s.close(); } catch { /* nie offen */ } }); }
  } throw new Error('Es sind keine Netzwerk-Ports frei.');
}

// Ablauf: connect() -> bei needPin die PIN am Fernseher ablesen, pin(code) -> open(). Ereignis "end" mit Text.
class AirplaySession extends EventEmitter {
  constructor({ host, port = 7000, me, peer = null, name = 'RemoteLink', log = () => {} }) { super(); Object.assign(this, { host, port, me, peer, name, log, over: false, stats: { fps: 0, dropped: 0 }, queue: 0 }); }
  post(p, b) { return this.r.call('Kopplung', 'POST', p, b, { 'X-Apple-HKP': this.hkp, ...(this.info.ownHap ? { 'X-Apple-Client-Name': this.name.replace(/[^\x20-\x7e]/g, '?'), 'X-Apple-Client-ID': this.me.id } : {}) }, 'application/octet-stream').then((r) => r.body); }
  async dial() { if (this.r) this.r.sock.destroy(); this.r = new Rtsp(this.host, this.port); await this.r.ready; this.hkp = 3; const i = await this.r.send('GET', '/info'); if (i.status !== 200) throw new Error(`Der Fernseher verrät seine Fähigkeiten nicht (${i.status}).`); const raw = plist.read(i.body); this.info = describe(raw); this.log('info', { ...this.info, features: String(raw.features), flags: raw.statusFlags }); }
  async connect() {
    await this.dial(); const { info } = this;
    if (!info.screen) throw new Error('Dieses Gerät kann per AirPlay nur Ton abspielen.'); if (info.password) throw new Error('Das Gerät verlangt ein AirPlay-Passwort. Stelle dort auf PIN oder „ohne“ um.'); if (!info.hap) throw new Error('Dieses Gerät verlangt Apples FairPlay. Das kann RemoteLink nicht.');
    if (this.peer) { try { this.secret = (await hap.pairVerify((p, b) => this.post(p, b), this.me, this.peer)).secret; this.r.encrypt(this.secret); return { needPin: false }; } catch (e) { this.log('verify', e.message); if (e.message.includes('anderer Fernseher')) throw e; this.peer = null; await this.dial(); } }
    if (!info.pin && info.transient) {
      try { this.hkp = info.ownHap ? 4 : 3; const s = await hap.pairSetup((p, b) => this.post(p, b), this.me, null); this.secret = (await s.finish()).secret; this.r.encrypt(this.secret); return { needPin: false }; } catch (e) { this.log('transient', e.message); await this.dial(); }
    }
    const s = await this.r.send('POST', '/pair-pin-start', null, { 'X-Apple-HKP': 3 }); this.log('pin-start', s.status); if (![200, 453].includes(s.status)) throw new Error(`Der Fernseher zeigt keine PIN an (${s.status}).`); return { needPin: true };
  }
  async pin(code) { const f = (p, b) => this.post(p, b); this.setup = await hap.pairSetup(f, this.me, code); const { peer } = await this.setup.finish(String(code)); this.peer = peer; this.secret = (await hap.pairVerify(f, this.me, peer)).secret; this.r.encrypt(this.secret); return peer; }
  async setupCall(what, uri, body) { const r = await this.r.send('SETUP', uri, plist.write(body)); let b = {}; try { if (r.body.length) b = plist.read(r.body); } catch { /* ohne Inhalt */ } this.log(what, r.status, JSON.stringify(b, (_, v) => (typeof v === 'bigint' ? String(v) : v && v.type === 'Buffer' ? '…' : v)).slice(0, 1500)); if (b.eventPort && !this.event) this.events(b.eventPort); if (b.timingPort) this.probe(b.timingPort); return { status: r.status, b }; }
  async open(viewer, { fps = 30, sound = null } = {}) {
    try {
      this.viewer = viewer; const [time, ctrl, data] = await ports3(); this.udp = [time, ctrl, data]; time.on('message', (b, r) => this.timing(b, r)); this.time = time;
      const id = crypto.randomInt(1, 2 ** 47); const base = `rtsp://${this.host}:${this.port}/${id}`; this.uri = base; const mac = this.me.id.replace(/-/g, '').slice(0, 12).match(/../g); mac[0] = ((parseInt(mac[0], 16) & 0xfc) | 2).toString(16).padStart(2, '0'); const dev = mac.join(':').toUpperCase(); const uuid = crypto.randomUUID().toUpperCase();
      const head = { deviceID: dev, macAddress: dev, sessionUUID: uuid, sourceVersion: '935.7.1', isScreenMirroringSession: true, timingProtocol: 'NTP', osBuildVersion: '13F69', model: 'RemoteLink', name: this.name, timingPort: time.address().port };
      const s1 = await this.setupCall('SETUP Sitzung', base, { ...head, updateSessionRequest: false, combinedGetInfoWithControlSetup: true }); const mediaFirst = s1.status !== 200; if (mediaFirst && ![400, 405, 406, 415, 455, 501].includes(s1.status)) throw new Error(`Der Fernseher lehnt das Spiegeln ab (${s1.status}).`); this.live = !mediaFirst; let skip = !!s1.b.skipRecord;
      // Ton: ALAC mit eigenem Schlüssel. Je nach Gerät gibt es zwei Schreibweisen
      let audio = null; const key = crypto.randomBytes(32);
      if (sound || mediaFirst) {
        const st = { type: 96, streamConnectionID: id, ct: 2, spf: SPF, sr: RATE, audioFormat: 0x40000, audioMode: 'default', usingScreen: true, latencyMin: 0, latencyMax: Math.round(LATENCY / 1000 * RATE), redundantAudio: 2, shk: key }; const cp = ctrl.address().port;
        const old = { ...st, controlPort: cp }; const neu = { ...st, isMedia: false, supportsDynamicStreamID: true, streamConnections: { streamConnectionTypeRTP: { streamConnectionKeyUseStreamEncryptionKey: true }, streamConnectionTypeRTCP: { streamConnectionKeyPort: cp } } };
        for (const x of this.info.streams ? [neu, old] : [old, neu]) {
          const r = await this.setupCall('SETUP Ton', base, { ...(mediaFirst ? head : {}), streams: [x] }); if (r.status !== 200) continue; this.live = true; skip = skip || !!r.b.skipRecord; const a = (r.b.streams || []).find((y) => y.type === 96) || {}; const c = a.streamConnections || {};
          audio = { data: c.streamConnectionTypeRTP?.streamConnectionKeyPort || a.dataPort, control: c.streamConnectionTypeRTCP?.streamConnectionKeyPort || a.controlPort }; break;
        }
        if (mediaFirst && !audio) throw new Error(`Der Fernseher lehnt das Spiegeln ab (${s1.status}).`); if (audio && !(audio.data && audio.control)) audio = null;
      }
      const vid = crypto.randomInt(1, 2 ** 47); const k = (n) => hap.hkdf(this.secret, 'Control-Salt', `Control-${n}-Encryption-Key`).subarray(0, 16);
      const v = await this.setupCall('SETUP Bild', `rtsp://${this.host}:${this.port}/${vid}`, { streams: [{ type: 110, streamConnectionID: vid, latencyMs: LATENCY, timestampInfo: ['SubSu', 'BePxT', 'AfPxT', 'BefEn', 'EmEnc'].map((name) => ({ name })), shk: k('Write'), shiv: k('Read') }] });
      const port = v.status === 200 && ((v.b.streams || []).find((x) => x.type === 110) || {}).dataPort; if (!port) throw new Error(`Der Fernseher nimmt das Bild nicht an (${v.status}).`); this.live = true;
      this.vkey = hap.hkdf(this.secret, `DataStream-Salt${vid}`, 'DataStream-Output-Encryption-Key'); this.frames = 0;
      this.out = net.connect({ host: this.host, port }); this.out.setNoDelay(true); this.out.on('error', () => {}); await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('Der Fernseher nimmt keine Bilddaten an.')), 5000); this.out.once('connect', () => { clearTimeout(t); res(); }); this.out.once('close', () => { clearTimeout(t); rej(new Error('Der Fernseher nimmt keine Bilddaten an.')); }); }); this.out.on('close', () => this.close('Am Fernseher beendet.')); this.out.on('data', () => {});
      if (!skip) { const r = await this.r.send('RECORD', base, null, { Session: uuid, Range: 'npt=0-', 'RTP-Info': 'seq=0;rtptime=0' }); this.log('RECORD', r.status); if (r.status !== 200) throw new Error(`Der Fernseher startet die Übertragung nicht (${r.status}).`); }
      if (sound && audio) { const r = await this.r.send('SET_PARAMETER', base, Buffer.from('volume: 0.000000\r\n'), {}, 'text/parameters'); this.log('Lautstärke', r.status); this.sound = new Sound(this, data, ctrl, audio, this.host, key); sound((pcm, sec) => { const at = this.clock(sec, false); if (at !== null) this.sound.add(pcm, at); }); }
      this.hasSound = !!(sound && audio); this.r.on('close', () => this.close('Die Verbindung zum Fernseher ist abgebrochen.')); if (this.r.closed) throw new Error('Der Fernseher hat die Verbindung getrennt.');
    } catch (e) { this.close(); throw e; }
    viewer.on('video', (v) => this.onVideo(v)); viewer.on('config', () => { this.sets = null; }); viewer.on('end', (t) => this.close(t || 'Übertragung beendet.')); this.needKey = true; viewer.requestKey();
    this.timers = [setInterval(() => { if (this.sent && !this.over) this.out.write(header(2, 0, 0n, 0x1e)); }, 1000), setInterval(() => { this.r.send('POST', '/feedback').catch(() => {}); }, 2000), setInterval(() => this.measure(), 1000)];
  }
  // Der Fernseher fragt unsere Uhr ab
  timing(b, r) { if (r.address !== this.host || b.length < 32 || (b[1] & 127) !== 0x52) return; const o = Buffer.alloc(32); o[0] = 0x80; o[1] = 0xd3; b.copy(o, 2, 2, 4); b.copy(o, 8, 24, 32); const t = ntp(now()); o.writeBigUInt64BE(t, 16); o.writeBigUInt64BE(t, 24); this.asked = (this.asked || 0) + 1; this.time.send(o, r.port, r.address, () => {}); }
  probe(port) { if (this.probed || !(port > 0 && port < 65536)) return; this.probed = true; for (let i = 1; i <= 3; i++) setTimeout(() => { if (this.over) return; const b = Buffer.alloc(32); b[0] = 0x80; b[1] = 0xd2; b.writeUInt16BE(i, 2); b.writeBigUInt64BE(ntp(now()), 24); this.time.send(b, port, this.host, () => {}); }, i * 100); }
  events(port) {
    const s = net.connect({ host: this.host, port }); this.event = s; s.on('error', () => {}); const c = new hap.Cipher(hap.hkdf(this.secret, 'Events-Salt', 'Events-Read-Encryption-Key'), hap.hkdf(this.secret, 'Events-Salt', 'Events-Write-Encryption-Key')); let buf = Buffer.alloc(0);
    s.on('data', (d) => { try { buf = Buffer.concat([buf, c.open(d)]); for (let m; (m = parse(buf));) { buf = buf.subarray(m.size); this.log('Ereignis', m.first); s.write(c.seal(Buffer.from(`${m.first.includes('HTTP') ? 'HTTP/1.1' : 'RTSP/1.0'} 200 OK\r\nCSeq: ${m.h.cseq || 0}\r\nContent-Length: 0\r\n\r\n`))); } } catch { s.destroy(); } });
  }
  // Medienzeit -> unsere Uhr, für Bild und Ton gemeinsam
  clock(sec, video) { const t = now(); let at = this.start === undefined ? null : this.start + sec * 1000; if (at === null || Math.abs(at - t) > 1500) { if (!video) return null; this.start = t - sec * 1000; at = t; } else if (video && at > t) { this.start -= at - t; at = t; } return at; }
  onVideo(v) {
    if (this.over) return; if (this.needKey && !v.key || !v.key && this.out.writableLength > 1.5e6) { if (!this.needKey) this.log('Stau', this.out.writableLength); this.needKey = true; this.stats.dropped++; this.viewer.requestKey(); return; } this.needKey = false;
    let ts = fixed(this.clock(v.time / 90000, true) + LATENCY); if (this.last && ts <= this.last) ts = this.last + 1n; this.last = ts; const { config } = this.viewer;
    if (v.key && this.sets !== config.avcC) { this.sets = config.avcC; const [sps, pps] = config.sets; const c = Buffer.concat([Buffer.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255]), sps, Buffer.from([1, pps.length >> 8, pps.length & 255]), pps, Buffer.from([2, 0, 0, 0])]); const h = header(1, c.length, ts, 0x116); for (const o of [16, 40, 56]) { h.writeFloatLE(config.width, o); h.writeFloatLE(config.height, o + 4); } this.out.write(h); this.out.write(c); }
    const l = []; for (const n of v.nals) { const t = n[0] & 31; if (t < 1 || t > 5) continue; const h = Buffer.alloc(4); h.writeUInt32BE(n.length); l.push(h, n); } const d = Buffer.concat(l); const h = header(0, d.length + 16, ts, 0); if (v.key) h[5] = 0x10; this.out.write(h); this.out.write(hap.seal(this.vkey, this.frames++, d, h)); this.sent = (this.sent || 0) + 1; this.stats.fps++;
  }
  measure() { const c = this.viewer.config; if (c && this.sent) this.viewer.send({ w: c.width, h: c.height, fps: this.stats.fps, dropped: this.stats.dropped, delay: LATENCY, muted: !this.hasSound, stalls: 0 }); this.stats.fps = 0; }
  close(reason) {
    if (this.over) return; this.over = true; (this.timers || []).forEach(clearInterval); if (this.sound) this.sound.close(); if (this.viewer) this.viewer.close(); if (this.out) this.out.destroy(); if (this.event) this.event.destroy(); setTimeout(() => (this.udp || []).forEach((s) => { try { s.close(); } catch { /* zu */ } }), 100);
    const { r } = this; if (r && !r.closed && this.live) r.send('TEARDOWN', this.uri, null, {}, ROOT, 2000).catch(() => {}).finally(() => r.sock.destroy()); else if (r) r.sock.destroy(); this.emit('end', reason || '');
  }
}
function header(type, size, ts, opt) { const h = Buffer.alloc(128); h.writeUInt32LE(size, 0); h[4] = type; h.writeUInt16LE(opt, 6); h.writeBigUInt64LE(ts, 8); return h; }
module.exports = { AirplaySession, describe, alac, parse, LATENCY };
