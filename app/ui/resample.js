// 48 kHz -> 44,1 kHz (147/160), Stück für Stück. Gefensterte Sinc-Kurve, damit nichts über 22 kHz zurückspiegelt.
const L = 147; const M = 160; const TAPS = 48;
const table = (() => { const t = new Float32Array(L * TAPS); const fc = 0.9 * L / M; for (let p = 0; p < L; p++) { let sum = 0; for (let i = 0; i < TAPS; i++) { const x = i - TAPS / 2 + 1 - p / L; const w = 0.42 + 0.5 * Math.cos(2 * Math.PI * x / TAPS) + 0.08 * Math.cos(4 * Math.PI * x / TAPS); const y = Math.PI * x * fc; t[p * TAPS + i] = w * (x === 0 ? 1 : Math.sin(y) / y); sum += t[p * TAPS + i]; } for (let i = 0; i < TAPS; i++) t[p * TAPS + i] /= sum; } return t; })();
export const LAG = (TAPS / 2) / 48000; // so weit hinkt die Ausgabe der Eingabe nach
export class Resampler {
  constructor() { this.rest = [new Float32Array(TAPS), new Float32Array(TAPS)]; this.pos = TAPS / 2 * L; } // pos in 1/147 Eingabewerten
  // l, r: Float32Array -> Int16Array, links/rechts im Wechsel
  push(l, r) {
    const a = [l, r].map((c, k) => { const b = new Float32Array(this.rest[k].length + c.length); b.set(this.rest[k]); b.set(c, this.rest[k].length); return b; }); const len = a[0].length; const n = Math.max(0, Math.floor(((len - TAPS / 2 - 1) * L - this.pos) / M) + 1); const out = new Int16Array(n * 2);
    for (let j = 0; j < n; j++) { const q = this.pos + j * M; const i0 = Math.floor(q / L) - TAPS / 2 + 1; const t = (q % L) * TAPS; for (let k = 0; k < 2; k++) { let s = 0; const c = a[k]; for (let i = 0; i < TAPS; i++) s += c[i0 + i] * table[t + i]; out[j * 2 + k] = Math.max(-32768, Math.min(32767, Math.round(s * 32767))); } }
    this.pos += n * M; const cut = Math.max(0, Math.floor(this.pos / L) - TAPS / 2); this.rest = a.map((c) => c.slice(cut)); this.pos -= cut * L; return out;
  }
}
