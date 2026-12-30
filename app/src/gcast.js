'use strict';
// Bildschirm auf Geräte mit Google Cast (Chromecast, Google TV, Android TV) spiegeln, mit demselben
// Protokoll wie Chrome: Steuerung über TLS (CASTV2), Bild und Ton verschlüsselt über UDP (Cast Streaming).
const tls = require('tls'); const dgram = require('dgram'); const crypto = require('crypto'); const { EventEmitter } = require('events');
const { annexB } = require('./viewer');
const NS = 'urn:x-cast:com.google.cast.'; const MIRROR = '0F5096E8'; const DELAY = 400; const MTU = 1400; const HEAD = 19;

// --- CastMessage (Protobuf mit sechs Feldern) ---
const varint = (n) => { const l = []; do { l.push((n & 127) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(l); };
const field = (n, s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([(n << 3) | 2]), varint(b.length), b]); };
function encode(source, dest, ns, payload) { const b = Buffer.concat([Buffer.from([8, 0]), field(2, source), field(3, dest), field(4, ns), Buffer.from([40, 0]), field(6, payload)]); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); }
function decode(b) {
  const m = {}; let o = 0; const num = () => { let n = 0; let f = 1; for (;;) { if (o >= b.length) throw new Error('Nachricht unvollständig'); const x = b[o++]; n += (x & 127) * f; f *= 128; if (x < 128) return n; } };
  while (o < b.length) { const t = num(); if ((t & 7) === 0) num(); else if ((t & 7) === 2) { const n = num(); if (o + n > b.length) throw new Error('Nachricht unvollständig'); m[t >> 3] = b.subarray(o, o + n); o += n; } else throw new Error('Unbekanntes Feld'); }
  const s = (i) => (m[i] ? m[i].toString() : ''); return { source: s(2), dest: s(3), ns: s(4), text: s(6) };
}
class Channel extends EventEmitter {
  constructor(host, port) {
    super(); this.id = 1000 + crypto.randomInt(8000); this.wait = new Map(); this.buf = Buffer.alloc(0); this.closed = false;
    // Cast-Geräte haben selbst ausgestellte Zertifikate
    this.sock = tls.connect({ host, port, rejectUnauthorized: false }); this.sock.setKeepAlive(true, 5000);
    this.ready = new Promise((res, rej) => { this.sock.once('secureConnect', res); this.sock.once('close', () => rej(new Error('Das Gerät antwortet nicht. Ist es eingeschaltet?'))); }); this.ready.catch(() => {});
    this.sock.on('error', () => {}); this.sock.on('close', () => this.end()); this.sock.on('data', (d) => { try { this.data(d); } catch { this.sock.destroy(); } });
    this.sock.setTimeout(15000, () => this.sock.destroy());
    this.ping = setInterval(() => this.send('receiver-0', 'tp.heartbeat', { type: 'PING' }), 5000);
  }
  data(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 4) { const n = this.buf.readUInt32BE(0); if (n > 1 << 20) throw new Error('zu groß'); if (this.buf.length < 4 + n) return; const m = decode(this.buf.subarray(4, 4 + n)); this.buf = this.buf.subarray(4 + n); this.message(m); }
  }
  message(m) {
    let j; try { j = JSON.parse(m.text); } catch { return; } if (!j || typeof j !== 'object') return;
    if (j.type === 'PING') { this.send(m.source, 'tp.heartbeat', { type: 'PONG' }); return; }
    const w = this.wait.get(j.requestId ?? j.seqNum); if (w && j.type !== 'PONG') { w.res(j); return; } this.emit('message', j, m);
  }
  send(dest, ns, body) { if (!this.sock.destroyed) this.sock.write(encode('sender-0', dest, NS + ns, JSON.stringify(body))); }
  request(dest, ns, body, key = 'requestId', ms = 15000) {
    const id = ++this.id; return new Promise((res, rej) => {
      const done = (f) => (x) => { clearTimeout(t); this.wait.delete(id); f(x); }; const t = setTimeout(() => this.wait.get(id)?.rej(new Error('Das Gerät antwortet nicht.')), ms);
      this.wait.set(id, { res: done(res), rej: done(rej) }); this.send(dest, ns, { ...body, [key]: id });
    });
  }
  end() { if (this.closed) return; this.closed = true; clearInterval(this.ping); for (const w of [...this.wait.values()]) w.rej(new Error('Das Gerät hat die Verbindung getrennt.')); this.emit('close'); }
}

// --- Cast Streaming: eine Spur ---
const ntp = (ms) => { const s = Math.floor(ms / 1000) + 2208988800; const b = Buffer.alloc(8); b.writeUInt32BE(s >>> 0, 0); b.writeUInt32BE(Math.floor((ms / 1000 % 1) * 2 ** 32) >>> 0, 4); return b; };
class Track {
  constructor(o) { Object.assign(this, o, { frame: -1, acked: -1, seq: crypto.randomInt(65536), sent: new Map(), packets: 0, octets: 0, last: null, heard: 0, resent: 0 }); }
  offer(index) {
    return { index, type: this.video ? 'video_source' : 'audio_source', codecName: this.video ? 'h264' : 'opus', rtpProfile: 'cast', rtpPayloadType: this.pt, ssrc: this.ssrc, targetDelay: DELAY, aesKey: this.key.toString('hex'), aesIvMask: this.iv.toString('hex'), timeBase: `1/${this.rate}`, receiverRtcpEventLog: false, codecParameter: '',
      ...(this.video ? { channels: 1, maxFrameRate: `${this.fps}/1`, maxBitRate: this.bitrate, protection: '', profile: 'high', level: '4', errorRecoveryMode: 'castv2', resolutions: [{ width: this.width, height: this.height }] } : { channels: 2, bitRate: 160000 }) };
  }
  // Ein Bild verschlüsseln und in Pakete zerlegen
  add(time, key, data) {
    const id = ++this.frame; const nonce = Buffer.alloc(16); nonce.writeUInt32BE(id >>> 0, 8); for (let i = 0; i < 16; i++) nonce[i] ^= this.iv[i];
    const c = crypto.createCipheriv('aes-128-ctr', this.key, nonce); const enc = Buffer.concat([c.update(data), c.final()]);
    const size = MTU - HEAD; const n = Math.max(1, Math.ceil(enc.length / size)); const l = []; const ts = Math.round(time) % 2 ** 32;
    for (let i = 0; i < n; i++) {
      const h = Buffer.alloc(HEAD); h[0] = 0x80; h[1] = this.pt | (i === n - 1 ? 0x80 : 0); h.writeUInt32BE(ts, 4); h.writeUInt32BE(this.ssrc, 8);
      h[12] = (key ? 0x80 : 0) | 0x40; h[13] = id & 255; h.writeUInt16BE(i, 14); h.writeUInt16BE(n - 1, 16); h[18] = (key ? id : id - 1) & 255; l.push(Buffer.concat([h, enc.subarray(i * size, (i + 1) * size)]));
    }
    this.sent.set(id, { l, at: Date.now() }); this.last = { ts, time }; return l;
  }
  stamp(p) { const b = Buffer.from(p); b.writeUInt16BE(this.seq, 2); this.seq = (this.seq + 1) & 0xffff; this.packets++; this.octets += b.length - HEAD; return b; }
  report(now, start) {
    // Zeitpunkt des Berichts in der Zeitrechnung der Spur
    const b = Buffer.alloc(28); b[0] = 0x80; b[1] = 200; b.writeUInt16BE(6, 2); b.writeUInt32BE(this.ssrc, 4); ntp(now).copy(b, 8); const ts = Math.round((now - start) / 1000 * this.rate); b.writeUInt32BE(((ts % 2 ** 32) + 2 ** 32) % 2 ** 32, 16); b.writeUInt32BE(this.packets % 2 ** 32, 20); b.writeUInt32BE(this.octets % 2 ** 32, 24); return b;
  }
  pending() { return this.frame - this.acked; }
}
// Rückmeldungen des Empfängers lesen: bestätigte Bilder, fehlende Pakete, Bitte um ein neues Schlüsselbild
function feedback(b, tracks) {
  const out = [];
  for (let o = 0; o + 4 <= b.length;) {
    const sub = b[o] & 31; const pt = b[o + 1]; const end = o + 4 + b.readUInt16BE(o + 2) * 4; if (b[o] >> 6 !== 2 || end > b.length) break; const p = b.subarray(o + 4, end); o = end; if (pt !== 206 || p.length < 8) continue;
    const t = tracks.find((x) => x.peer === p.readUInt32BE(0) && x.ssrc === p.readUInt32BE(4)); if (!t) continue; if (sub === 1) { out.push({ t, key: true }); continue; }
    if (sub !== 15 || p.length < 16 || p.toString('latin1', 8, 12) !== 'CAST') continue;
    const near = (low, max) => max - ((((max - low) % 256) + 256) % 256); const ack = near(p[12], t.frame); const lost = []; const count = p[13]; if (p.length < 16 + count * 4) continue;
    for (let i = 0; i < count; i++) { const q = 16 + i * 4; const f = ack + 1 + ((((p[q] - ack - 1) % 256) + 256) % 256); const id = p.readUInt16BE(q + 1); lost.push([f, id]); if (id !== 0xffff) for (let k = 0; k < 8; k++) if (p[q + 3] >> k & 1) lost.push([f, id + 1 + k]); }
    out.push({ t, ack, lost, delay: p.readUInt16BE(14) });
  }
  return out;
}

// viewer liefert Bild und Ton. Ereignis "end" mit Text, wenn das Gerät oder jemand anders beendet hat.
class CastSession extends EventEmitter {
  constructor({ host, port = 8009, viewer, fps = 30, kbit = 8000, width = 1920, height = 1080 }) {
    super(); this.host = host; this.viewer = viewer; this.over = false; this.queue = []; this.needKey = true; this.stats = { fps: 0, dropped: 0 }; this.start = 0;
    const track = (o) => new Track({ key: crypto.randomBytes(16), iv: crypto.randomBytes(16), ...o }); const s = crypto.randomInt(1, 2 ** 30);
    this.audio = track({ video: false, pt: 127, ssrc: s, rate: 48000 }); this.video = track({ video: true, pt: 96, ssrc: s + 2, rate: 90000, fps, bitrate: kbit * 1000, width, height }); this.ch = new Channel(host, port);
  }
  async open() {
    try {
      const { ch } = this; await ch.ready; ch.send('receiver-0', 'tp.connection', { type: 'CONNECT', userAgent: 'RemoteLink' });
      const r = await ch.request('receiver-0', 'receiver', { type: 'LAUNCH', appId: MIRROR, language: 'de-AT' }, 'requestId', 30000); if (r.type === 'LAUNCH_ERROR') throw new Error(`Das Gerät kann den Bildschirm nicht spiegeln (${r.reason || 'ohne Grund'}).`);
      let app = this.app(r); for (let i = 0; !app && i < 20; i++) { await new Promise((k) => setTimeout(k, 500)); app = this.app(await ch.request('receiver-0', 'receiver', { type: 'GET_STATUS' })); }
      if (!app) throw new Error('Das Gerät hat die Spiegelung nicht gestartet.'); this.sid = app.sessionId; this.dest = app.transportId;
      ch.send(this.dest, 'tp.connection', { type: 'CONNECT', userAgent: 'RemoteLink' });
      ch.on('message', (j, m) => { if (j.type === 'CLOSE' && m.source === this.dest || j.type === 'RECEIVER_STATUS' && this.sid && !(j.status?.applications || []).some((a) => a.sessionId === this.sid)) this.close('Am Fernseher beendet.'); });
      const a = await ch.request(this.dest, 'webrtc', { type: 'OFFER', offer: { castMode: 'mirroring', supportedStreams: [this.audio.offer(0), this.video.offer(1)] } }, 'seqNum');
      if (a.result !== 'ok' || !a.answer) throw new Error(`Das Gerät lehnt die Übertragung ab (${a.error?.description || a.error?.code || 'ohne Grund'}).`);
      [this.audio, this.video].forEach((t, i) => { const k = (a.answer.sendIndexes || []).indexOf(i); t.on = k >= 0; t.peer = k >= 0 ? a.answer.ssrcs[k] : 0; }); if (!this.video.on) throw new Error('Das Gerät nimmt kein H.264-Bild an.');
      const port = Number(a.answer.udpPort); if (!(port > 0 && port < 65536)) throw new Error('Das Gerät nennt keinen gültigen Port.');
      await new Promise((res, rej) => { this.udp = dgram.createSocket('udp4'); this.udp.once('error', rej); this.udp.connect(port, this.host, () => { this.udp.removeListener('error', rej); this.udp.on('error', () => {}); try { this.udp.setSendBufferSize(1 << 20); } catch { /* Vorgabe reicht */ } res(); }); });
      this.udp.on('message', (b) => { try { this.receive(b); } catch { /* fehlerhaftes Paket */ } });
      ch.on('close', () => this.close('Die Verbindung zum Fernseher ist abgebrochen.')); if (ch.closed) throw new Error('Das Gerät hat die Verbindung getrennt.');
    } catch (e) { this.close(); throw e; }
    const { viewer } = this; viewer.on('video', (v) => this.onVideo(v)); viewer.on('audio', (x) => this.onAudio(x)); viewer.on('end', (t) => this.close(t || 'Übertragung beendet.')); viewer.requestKey();
    this.timers = [setInterval(() => this.flush(), 4), setInterval(() => this.reports(), 500), setInterval(() => this.watch(), 100), setInterval(() => this.measure(), 1000)];
  }
  app(r) { return (r.status?.applications || []).find((a) => a.appId === MIRROR && a.transportId); }
  // Medienzeit 0 liegt bei "start"; nach Pausen oder neuer Aufnahme läuft die Zeitrechnung lückenlos weiter
  clock(sec, isVideo) {
    const now = Date.now(); const at = this.start + (sec + (this.shift || 0)) * 1000;
    if (!this.start) this.start = now - sec * 1000; else if (Math.abs(at - now) > 1500) { if (!isVideo) return -1; this.shift = (now - this.start) / 1000 - sec; this.needKey = true; }
    return sec + (this.shift || 0);
  }
  onVideo(v) {
    if (this.over) return; const t = this.video; if (this.needKey && !v.key) { this.viewer.requestKey(); this.stats.dropped++; return; }
    // Kommt der Fernseher nicht nach, lieber Bilder auslassen als Verzögerung aufbauen
    if (!v.key && (t.pending() > 60 || this.backlog() > 700)) { this.needKey = true; this.stats.dropped++; return; }
    const sec = this.clock(v.time / 90000, true); if (this.needKey && !v.key) return; if (t.last && sec * 90000 <= t.last.time) return;
    this.needKey = false; const nals = v.nals.filter((n) => ![7, 8, 9].includes(n[0] & 31)); this.push(t, sec * 90000, v.key, annexB(v.key ? [...this.viewer.config.sets, ...nals] : nals));
  }
  onAudio(a) { const t = this.audio; if (this.over || !t.on || !this.start || t.pending() > 110) return; const sec = this.clock(a.time / 48000, false); if (sec < 0 || t.last && sec * 48000 <= t.last.time) return; this.push(t, sec * 48000, true, a.data); }
  push(t, time, key, data) { if (t.frame < 0) this.udp.send(t.report(Date.now(), this.start)); const l = t.add(time, key, data); const q = l.map((p) => [t, p]); if (t.video) this.queue.push(...q); else this.queue.unshift(...q); this.flush(); }
  backlog() { const o = this.video.sent.get(this.video.acked + 1); return o ? Date.now() - o.at : 0; }
  // In kleinen Portionen senden, damit WLAN und Fernseher keine Pakete verlieren
  flush() { const now = Date.now(); if (now - (this.tick || 0) >= 4) { this.tick = now; this.quota = 40; } while (this.quota > 0 && this.queue.length) { this.quota--; const [t, p] = this.queue.shift(); this.udp.send(t.stamp(p)); } }
  reports() { const now = Date.now(); for (const t of [this.audio, this.video]) if (t.on && t.frame >= 0) this.udp.send(t.report(now, this.start)); }
  receive(b) {
    if (b.length < 8 || b[1] < 200 || b[1] > 207) return;
    for (const f of feedback(b, [this.audio, this.video])) {
      const { t } = f; t.heard = Date.now(); if (f.key) { if (t.video) { this.needKey = true; this.viewer.requestKey(); } continue; }
      if (f.ack > t.acked && f.ack <= t.frame) { for (let i = t.acked + 1; i <= f.ack; i++) t.sent.delete(i); if (t.video) this.stats.fps += f.ack - t.acked; t.acked = f.ack; }
      for (const [id, k] of f.lost) this.resend(t, id, k);
    }
  }
  resend(t, id, k) {
    const s = t.sent.get(id); if (!s) return; const now = Date.now(); s.again = s.again || new Map();
    for (const i of k === 0xffff ? s.l.keys() : [k]) { if (!s.l[i] || now - Math.max(s.again.get(i) || 0, s.at) < 40) continue; s.again.set(i, now); t.resent++; this.queue.unshift([t, s.l[i]]); }
  }
  // Ging das letzte Paket verloren, weiß der Fernseher nichts davon: noch einmal schicken
  watch() { const now = Date.now(); for (const t of [this.audio, this.video]) if (t.on && t.pending() > 0 && now - t.heard > 250) { const s = t.sent.get(t.frame); if (s && now - s.at > 150) this.queue.push([t, s.l.at(-1)]); } if (this.video.frame > 30 && now - Math.max(this.video.heard, this.start) > 12000) this.close('Der Fernseher empfängt kein Bild. Blockiert eine Firewall die Verbindung?'); }
  measure() { const c = this.viewer.config; if (c && this.video.frame >= 0) this.viewer.send({ w: c.width, h: c.height, fps: this.stats.fps, dropped: this.stats.dropped, delay: DELAY, muted: !this.audio.on, stalls: 0 }); this.stats.fps = 0; }
  close(reason) {
    if (this.over) return; this.over = true; (this.timers || []).forEach(clearInterval); this.viewer.close(); if (this.udp) try { this.udp.close(); } catch { /* schon zu */ }
    if (this.sid && !this.ch.closed) { this.ch.send('receiver-0', 'receiver', { type: 'STOP', sessionId: this.sid, requestId: ++this.ch.id }); setTimeout(() => this.ch.sock.destroy(), 500); } else this.ch.sock.destroy();
    this.emit('end', reason || '');
  }
}
module.exports = { CastSession, Channel, Track, feedback, encode, decode, MIRROR };
