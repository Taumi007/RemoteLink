import assert from 'node:assert'; import { Ring } from '../ui/sound-worklet.js';
// Eine Stunde mit auseinanderlaufenden Uhren (±100 ppm): keine Aussetzer, Verzögerung bleibt klein
for (const drift of [1e-4, -1e-4]) { const g = new Ring(48000, 1); const l = new Float32Array(128); let due = 0; let max = 0; for (let i = 0; i < 48000 * 900 / 128; i++) { due += 128 * (1 + drift); while (due >= 480) { due -= 480; g.push(new Uint8Array(960).fill(1)); } g.pull(l, l); max = Math.max(max, g.n); } assert.equal(g.gaps, 0, `Aussetzer ${drift}`); assert(max < 48 * 120, `${max / 48} ms`); }
const g = new Ring(48000, 2); g.push(new Uint8Array(48000 * 2)); assert(g.n <= g.want, 'Rückstand übersprungen'); console.log('ok Fernton-Puffer');
