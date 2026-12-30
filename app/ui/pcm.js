// Tonpuffer: nimmt Stereo-Ton in beliebigen Portionen an und gibt lückenlos feste Blöcke ab.
// Fehlt etwas (unter Windows kommt bei Stille gar nichts), wird mit Stille aufgefüllt.
export class Pcm {
  constructor(rate = 48000, lead = 0.04, max = 0.12) { this.buf = new Float32Array(rate * 2 * 2); this.cap = rate * 2; this.r = 0; this.n = 0; this.lead = Math.round(lead * rate); this.max = Math.round(max * rate); this.playing = false; }
  push(l, r) {
    for (let i = 0; i < l.length; i++) { const p = (this.r + this.n) % this.cap; this.buf[p * 2] = l[i]; this.buf[p * 2 + 1] = r[i]; if (this.n < this.cap) this.n++; else this.r = (this.r + 1) % this.cap; }
    // Zu viel angestaut (Uhren laufen auseinander): Verzögerung wieder abbauen
    if (this.n > this.max + l.length) { const drop = this.n - this.lead; this.r = (this.r + drop) % this.cap; this.n -= drop; }
  }
  // erst L, dann R (Format "f32-planar")
  take(count) {
    const out = new Float32Array(count * 2); if (!this.playing && this.n < this.lead + count) return out; this.playing = true; const k = Math.min(count, this.n);
    for (let i = 0; i < k; i++) { const p = (this.r + i) % this.cap; out[i] = this.buf[p * 2]; out[count + i] = this.buf[p * 2 + 1]; }
    this.r = (this.r + k) % this.cap; this.n -= k; if (k < count) this.playing = false; return out;
  }
}
