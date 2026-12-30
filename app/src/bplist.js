'use strict';
// Apples binäres Property-List-Format, so weit AirPlay es braucht. Ganze Zahlen über 2^53 kommen als BigInt zurück.
class Real { constructor(v) { this.v = v; } }
function write(root) {
  const objs = []; const num = (n, size) => { const b = Buffer.alloc(size); b.writeUIntBE(n, 0, size); return b; }; const head = (t, n) => (n < 15 ? Buffer.from([t << 4 | n]) : Buffer.concat([Buffer.from([t << 4 | 15, 0x12]), num(n, 4)]));
  const add = (v) => {
    const i = objs.length; objs.push(null); let f;
    if (typeof v === 'boolean') f = () => Buffer.from([v ? 9 : 8]);
    else if (typeof v === 'bigint' || Number.isInteger(v)) f = () => { const n = BigInt(v); if (n < 0n || n > 0xffffffffn) { const b = Buffer.alloc(9); b[0] = 0x13; b.writeBigInt64BE(BigInt.asIntN(64, n), 1); return b; } const s = n < 256n ? 1 : n < 65536n ? 2 : 4; return Buffer.concat([Buffer.from([0x10 | Math.log2(s)]), num(Number(n), s)]); };
    else if (v instanceof Real || typeof v === 'number') f = () => { const b = Buffer.alloc(9); b[0] = 0x23; b.writeDoubleBE(Number(v.v ?? v), 1); return b; };
    else if (typeof v === 'string') f = () => { if (/^[\x00-\x7f]*$/.test(v)) return Buffer.concat([head(5, v.length), Buffer.from(v, 'latin1')]); return Buffer.concat([head(6, v.length), Buffer.from(v, 'utf16le').swap16()]); };
    else if (Buffer.isBuffer(v)) f = () => Buffer.concat([head(4, v.length), v]);
    else if (Array.isArray(v)) { const r = v.map(add); f = (s) => Buffer.concat([head(10, r.length), ...r.map((x) => num(x, s))]); }
    else { const e = Object.entries(v).filter(([, x]) => x !== undefined); const k = e.map(([x]) => add(x)); const w = e.map(([, x]) => add(x)); f = (s) => Buffer.concat([head(13, e.length), ...[...k, ...w].map((x) => num(x, s))]); }
    objs[i] = f; return i;
  };
  add(root); const s = objs.length < 256 ? 1 : 2; const l = [Buffer.from('bplist00')]; let at = 8; const off = []; for (const f of objs) { const b = f(s); off.push(at); at += b.length; l.push(b); }
  const t = Buffer.alloc(32); t[6] = 4; t[7] = s; t.writeUInt32BE(objs.length, 12); t.writeUInt32BE(at, 28); return Buffer.concat([...l, ...off.map((o) => num(o, 4)), t]);
}
function read(b) {
  if (b.length < 40 || b.toString('latin1', 0, 6) !== 'bplist') throw new Error('keine Property List'); const t = b.subarray(-32); const os = t[6]; const rs = t[7]; const n = t.readUInt32BE(12); const table = t.readUInt32BE(28); if (n > 100000) throw new Error('zu groß');
  const get = (i, deep) => {
    if (deep > 40 || i >= n) throw new Error('beschädigt'); let o = b.readUIntBE(table + i * os, os); const m = b[o++]; const type = m >> 4; let len = m & 15; const int = (p, s) => (s === 8 ? b.readBigInt64BE(p) : s === 16 ? b.readBigUInt64BE(p + 8) : b.readUIntBE(p, s)); const small = (v) => (typeof v === 'bigint' && v >= -(2n ** 53n) && v <= 2n ** 53n ? Number(v) : v);
    if (type === 0) return len === 9 ? true : len === 8 ? false : null; if (type === 1) return small(int(o, 2 ** len)); if (type === 2) return len === 2 ? b.readFloatBE(o) : b.readDoubleBE(o); if (type === 3) return b.readDoubleBE(o);
    if (len === 15) { const s = 2 ** (b[o] & 15); len = Number(int(o + 1, s)); o += 1 + s; } if (len > b.length) throw new Error('beschädigt');
    if (type === 4) return Buffer.from(b.subarray(o, o + len)); if (type === 5) return b.toString('latin1', o, o + len); if (type === 6) return Buffer.from(b.subarray(o, o + len * 2)).swap16().toString('utf16le'); const ref = (k) => get(b.readUIntBE(o + k * rs, rs), deep + 1);
    if (type === 10) return Array.from({ length: len }, (_, k) => ref(k)); if (type === 13) return Object.fromEntries(Array.from({ length: len }, (_, k) => [ref(k), ref(k + len)])); return null;
  };
  return get(b.readUIntBE(t.length && b.length - 32 + 16, 6) * 65536 + b.readUInt16BE(b.length - 32 + 22), 0);
}
module.exports = { write, read, Real };
