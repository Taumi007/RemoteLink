// Bild eines Mac als Video über dem VNC-Bild. Maus, Tastatur und Zeigerform laufen weiter über VNC; dessen
// Bild wird währenddessen nur noch selten geholt. Fällt das Video aus, ist das VNC-Bild sofort wieder da.
import { Decoder } from './video.js';
let slow = false;
export function throttle(RFB) { const o = RFB.messages.fbUpdateRequest; RFB.messages.fbUpdateRequest = (s, inc, ...a) => { if (slow && inc) setTimeout(() => { try { o(s, inc, ...a); } catch { /* getrennt */ } }, 200); else o(s, inc, ...a); }; }
export class MacVideo {
  // area() liefert den gezeigten Ausschnitt in Bildpunkten der VNC-Fläche, open(id, wish) öffnet den Kanal
  constructor({ rfb, area, wish, open, close, send, note, bad }) {
    this.o = { rfb, area, close, send, note }; this.id = `v${crypto.randomUUID()}`; this.buf = []; this.len = 0; this.on = false; this.dead = false;
    this.cv = document.createElement('canvas'); this.cv.className = 'macvideo'; this.cv.hidden = true; document.querySelector('#screen').append(this.cv); this.cx = this.cv.getContext('2d', { alpha: false, desynchronized: true });
    this.dec = new Decoder((e) => { const c = this.stats.codec; this.stop(); if (!bad(c)) note(`Video: ${e.message}`); }); queueMicrotask(() => open(this.id, wish));
  }
  get stats() { return this.dec.stats; }
  event(ev, d) { if (this.dead) return; if (ev === 'data') { this.buf.push(d); this.len += d.length; this.parse(); } else if (ev === 'fail') { if (d.code !== 'ssh') this.o.note(d.message); this.stop(); } else if (ev === 'close') this.stop(); }
  parse() {
    for (;;) {
      if (this.len < 10) return; if (this.buf[0].length < 10) this.join(); const h = this.buf[0]; const n = (h[0] << 24 | h[1] << 16 | h[2] << 8 | h[3]) >>> 0; if (this.len < n + 10) return; if (h.length < n + 10) this.join();
      const b = this.buf[0]; const data = b.slice(10, 10 + n); const rest = b.subarray(10 + n); this.len -= n + 10; if (rest.length) this.buf[0] = rest; else this.buf.shift();
      if (!b[4]) { const t = new TextDecoder().decode(data); if (t !== 'mehrere') this.o.note(t); this.stop(); return; } this.frame(data, b[4], b[5], b[6] << 8 | b[7], b[8] << 8 | b[9]); if (this.dead) return;
    }
  }
  join() { const o = new Uint8Array(this.len); let p = 0; for (const x of this.buf) { o.set(x, p); p += x.length; } this.buf = [o]; }
  frame(data, codec, fl, w, h) {
    this.dec.stats.hw = !!(fl & 4); const p = this.dec.decode(data, codec, !!(fl & 1), !!(fl & 2), w, h); if (!p) { this.o.send(this.id, 'ack\n'); return; }
    p.promise.then(() => {
      if (this.dead) { if (p.frame) p.frame.close(); return; } this.o.send(this.id, 'ack\n'); if (!p.frame) return;
      if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; } this.cx.drawImage(p.frame, 0, 0, w, h); p.frame.close();
      if (!this.on) { this.on = true; slow = true; this.cv.hidden = false; } this.place();
    });
  }
  // Über den passenden Teil des VNC-Bildes legen
  place() {
    const c = this.o.rfb._canvas.getBoundingClientRect(); const box = this.cv.parentElement.getBoundingClientRect(); const s = this.cv.style; const v = [c.left - box.left, c.top - box.top, c.width, c.height].map((x) => `${x}px`);
    if (s.left !== v[0]) s.left = v[0]; if (s.top !== v[1]) s.top = v[1]; if (s.width !== v[2]) s.width = v[2]; if (s.height !== v[3]) s.height = v[3];
  }
  stop() { if (this.dead) return; this.dead = true; slow = false; this.dec.close(); this.cv.remove(); this.o.close(this.id); }
}
