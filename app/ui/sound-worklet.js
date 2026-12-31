// Ringpuffer für 16-Bit-Ton. Laufen die Uhren beider Geräte auseinander, wird unhörbar nachgestellt:
// je Block höchstens ein Wert weniger oder doppelt. Nur ein großer Rückstand wird übersprungen.
export class Ring {
  constructor(rate, ch) { this.ch = ch; this.cap = rate; this.l = new Float32Array(rate); this.r = new Float32Array(rate); this.p = 0; this.n = 0; this.want = Math.round(rate * 0.05); this.avg = this.want; this.on = false; this.gaps = 0; this.peak = 0; }
  push(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const s = 2 * this.ch; const k = Math.floor(b.byteLength / s);
    for (let i = 0; i < k; i++) { const at = (this.p + this.n) % this.cap; const x = v.getInt16(i * s, true) / 32768; this.l[at] = x; this.r[at] = this.ch > 1 ? v.getInt16(i * s + 2, true) / 32768 : x; if (this.n < this.cap) this.n++; else this.p = (this.p + 1) % this.cap; }
    if (this.n > this.want * 5) this.drop(this.n - this.want);
  }
  drop(k) { this.p = (this.p + k) % this.cap; this.n -= k; }
  pull(l, r) {
    const len = l.length; if (!this.on) { if (this.n < this.want) return; this.on = true; this.avg = this.n; }
    this.avg += (this.n - this.avg) / 200; const step = this.avg > this.want * 1.6 ? 1 : this.avg < this.want * 0.5 ? -1 : 0;
    for (let i = 0; i < len; i++) {
      if (!this.n) { this.on = false; this.gaps++; return; } l[i] = this.l[this.p]; r[i] = this.r[this.p]; this.peak = Math.max(this.peak, Math.abs(l[i]));
      if (step === 1 && i === 0 && this.n > 1) this.drop(1); if (!(step === -1 && i === 0)) this.drop(1);
    }
  }
}
if (typeof AudioWorkletProcessor !== 'undefined') registerProcessor('fernton', class extends AudioWorkletProcessor {
  constructor(o) { super(); this.ring = new Ring(sampleRate, o.processorOptions.ch); this.k = 0; this.port.onmessage = (e) => this.ring.push(e.data); }
  process(_, out) { const [l, r] = out[0]; this.ring.pull(l, r || new Float32Array(l.length)); if (++this.k % 100 === 0) { const g = this.ring; this.port.postMessage({ fill: Math.round(g.n * 1000 / sampleRate), gaps: g.gaps, peak: g.peak }); g.peak = 0; } return true; }
});
