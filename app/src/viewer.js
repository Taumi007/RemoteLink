'use strict';
// Holt den Videostrom wie ein Fernseher vom Server und zerlegt ihn in einzelne H.264-Bilder und Opus-Pakete.
// Damit speisen gcast.js und airplay.js Geräte, die unsere Seite nicht selbst öffnen können.
const { EventEmitter } = require('events');
const START = Buffer.from([0, 0, 0, 1]);

function find(b, type) { const i = b.indexOf(type, 4, 'latin1'); if (i < 0) throw new Error(`${type} fehlt`); return b.subarray(i + 4, i - 4 + b.readUInt32BE(i - 4)); }
// avcC -> SPS und PPS
function parameterSets(avcC) {
  const out = []; let o = 5;
  for (const mask of [31, 255]) { let n = avcC[o++] & mask; while (n--) { const l = avcC.readUInt16BE(o); out.push(avcC.subarray(o + 2, o + 2 + l)); o += 2 + l; } }
  return out;
}
const annexB = (nals) => Buffer.concat(nals.flatMap((n) => [START, n]));
// Ein Stück aus ui/mp4.js: genau ein Bild bzw. Paket
function sample(b) { const t = find(b, 'tfdt'); const i = b.indexOf('mdat', 0, 'latin1'); return { time: Number(t.readBigUInt64BE(4)), data: b.subarray(i + 4) }; }
function nalUnits(d) { const l = []; for (let o = 0; o + 4 <= d.length;) { const n = d.readUInt32BE(o); l.push(d.subarray(o + 4, o + 4 + n)); o += 4 + n; } return l; }

// Ereignisse: config {width,height,avcC,sets}, video {time (90 kHz), key, nals}, audio {time (48 kHz), data}, pause, end
class Viewer extends EventEmitter {
  constructor(url, audio = true) { super(); this.url = url; this.audio = audio; this.over = false; this.fails = 0; this.connect(); }
  connect() {
    const u = new URL(this.url); const ws = new WebSocket(`ws://${u.host}${u.pathname}/ws?video=1&audio=${this.audio ? 1 : 0}`, { headers: { Origin: `http://${u.host}` } }); this.ws = ws; ws.binaryType = 'arraybuffer'; let video = false;
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') { if (e.data === 'video') video = true; else if (e.data !== 'waiting') { this.emit('pause'); ws.close(); } return; }
      if (!video) { this.emit('pause'); ws.close(); return; } // Einzelbilder (gesperrt): warten, bis es wieder Video gibt
      this.fails = 0; this.message(Buffer.from(e.data));
    };
    ws.onerror = () => {};
    ws.onclose = (e) => {
      if (this.over) return; if (e.code === 4000 || e.code === 4001 || ++this.fails > 40) { this.close(); this.emit('end', e.code === 4001 ? 'Die Übertragung wurde abgelehnt.' : ''); return; }
      this.timer = setTimeout(() => this.connect(), e.code === 4002 ? 300 : 2000);
    };
  }
  message(b) {
    const type = b[0]; const body = b.subarray(2);
    if (type === 1) { const c = JSON.parse(body.toString()); const avcC = Buffer.from(find(Buffer.from(c.video, 'base64'), 'avcC')); this.config = { width: c.width, height: c.height, audio: !!c.audio, avcC, sets: parameterSets(avcC) }; this.emit('config', this.config); return; }
    if (!this.config && type === 2) return; const s = sample(body);
    if (type === 2) this.emit('video', { time: s.time, key: (b[1] & 1) !== 0, nals: nalUnits(s.data) }); else if (type === 3) this.emit('audio', s);
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  requestKey() { const t = Date.now(); if (t - (this.asked || 0) < 400) return; this.asked = t; this.send({ key: true }); }
  close() { this.over = true; clearTimeout(this.timer); this.ws.close(); }
}
module.exports = { Viewer, annexB, sample, nalUnits, parameterSets };
