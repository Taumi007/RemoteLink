// Bausteine für AirPlay, die ohne Fernseher prüfbar sind. Ob ein echter Fernseher mitspielt, zeigt nur ein Versuch dort.
import assert from 'node:assert'; import { createRequire } from 'node:module'; import { Resampler, LAG } from '../ui/resample.js';
const require = createRequire(import.meta.url); const { alac, describe } = require('../src/airplay'); const hap = require('../src/hap'); const plist = require('../src/bplist');
// Resampler: Ton bleibt Ton, keine Sprünge an den Stückgrenzen, richtige Länge und Lage
const f = 1000; const r = new Resampler(); const out = []; const N = 960; for (let k = 0; k < 100; k++) { const a = new Float32Array(N); for (let i = 0; i < N; i++) a[i] = 0.5 * Math.sin(2 * Math.PI * f * (k * N + i) / 48000); out.push(...r.push(a, a)); }
const n = out.length / 2; assert(Math.abs(n - 88200) < 50, `Länge ${n}`); let worst = 0; for (let i = 200; i < n; i++) worst = Math.max(worst, Math.abs(out[i * 2] / 32767 - 0.5 * Math.sin(2 * Math.PI * f * (i / 44100 - LAG)))); assert(worst < 0.002, `Abweichung ${worst}`); console.log('ok 48 -> 44,1 kHz, Abweichung', worst.toFixed(5));
// Töne über 22,05 kHz dürfen nicht hörbar zurückspiegeln
const q = new Resampler(); const h = new Float32Array(9600).map((_, i) => Math.sin(2 * Math.PI * 23500 * i / 48000)); const z = q.push(h, h).slice(400); assert(Math.max(...z.map(Math.abs)) < 400, `Spiegelton ${Math.max(...z.map(Math.abs))}`); console.log('ok keine Spiegeltöne');
// ALAC ohne Kompression: 23 Bit Kopf, 16 Bit je Wert, Endmarke
const pcm = Int16Array.from({ length: 704 }, (_, i) => i * 91 - 32000); const b = alac(pcm); const bit = (o, l) => { let v = 0; for (let i = 0; i < l; i++) v = v * 2 + (b[(o + i) >> 3] >> (7 - (o + i) % 8) & 1); return v; }; assert.equal(bit(0, 3), 1); assert.equal(bit(22, 1), 1); pcm.forEach((v, i) => assert.equal(bit(23 + i * 16, 16), v & 0xffff)); assert.equal(bit(23 + 704 * 16, 3), 7); console.log('ok ALAC');
// Angaben eines echten Samsung Q60DD
const d = describe({ name: 'TV', model: 'Q60DD', features: 255525703439583952n, statusFlags: 580 }); assert(d.screen && d.hap && d.pin && !d.password); console.log('ok Samsung wird als koppelbar erkannt');
// RFC 8439, 2.8.2 (Schlüssel und Text), hier nur Umkehrbarkeit und Schutz gegen Änderungen
const key = Buffer.alloc(32, 7); const c = hap.seal(key, 5, Buffer.from('Hallo'), Buffer.from('x')); assert.equal(hap.unseal(key, 5, c, Buffer.from('x')).toString(), 'Hallo'); c[0] ^= 1; assert.throws(() => hap.unseal(key, 5, c, Buffer.from('x')));
const big = Buffer.alloc(600, 3); assert(hap.untlv(hap.tlv({ pub: big, state: 1 })).pub.equals(big)); const o = { a: [1, 'ä', true], b: Buffer.from('xy'), c: 255525703439583952n }; const p = plist.read(plist.write(o)); assert.equal(p.a[1], 'ä'); assert.equal(BigInt(p.c), o.c); console.log('ok Verschlüsselung und Datenformate');
