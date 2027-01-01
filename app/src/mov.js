'use strict';
// Schreibt eine Aufnahme als MOV: ein Bild und beliebig viele getrennte Tonspuren ohne Kompression. Solche
// Dateien öffnet jedes Schnittprogramm. Die Liste der Bilder steht bis zum Ende in einer Begleitdatei
// (.teil); stürzt der PC ab, wird die Aufnahme daraus beim nächsten Start noch fertig geschrieben.
const fsp = require('fs/promises');
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff); return b; }; const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }; const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; }; const zero = (n) => Buffer.alloc(n); const str = (s) => Buffer.from(s, 'latin1');
const box = (t, ...c) => { const b = Buffer.concat(c); return Buffer.concat([u32(b.length + 8), str(t), b]); }; const full = (t, f, ...c) => box(t, u32(f), ...c);
const MATRIX = Buffer.concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32)); const SCALE = 600; const RATE = 48000;
const table = (n, each, f) => { const b = Buffer.alloc(n * each); for (let i = 0; i < n; i++) f(b, i * each, i); return b; };
const HEAD = Buffer.concat([box('ftyp', str('qt  '), u32(0x200), str('qt  ')), u32(1), str('mdat'), u64(16)]); // Größe von mdat folgt am Schluss

function trak(id, t, movie) {
  const video = t.kind === 'video'; const len = Math.round(t.length / t.scale * SCALE); const url = box('dinf', full('dref', 0, u32(1), full('url ', 1))); const name = Buffer.from(t.name || '', 'utf8');
  const entry = video ? box(t.fourcc, zero(6), u16(1), zero(16), u16(t.w), u16(t.h), u32(0x480000), u32(0x480000), u32(0), u16(1), zero(32), u16(24), u16(0xffff), box(t.fourcc === 'avc1' ? 'avcC' : 'hvcC', Buffer.from(t.desc, 'base64')), box('colr', str('nclc'), u16(1), u16(1), u16(1)))
    : box('sowt', zero(6), u16(1), zero(8), u16(t.ch), u16(16), u32(0), u32(RATE * 65536));
  const c = t.chunks; const far = c.length && c[c.length - 1].at > 0xfffffff0;
  const stbl = box('stbl', full('stsd', 0, u32(1), entry), video ? full('stts', 0, u32(c.length), table(c.length, 8, (b, o, i) => { b.writeUInt32BE(1, o); b.writeUInt32BE((i + 1 < c.length ? c[i + 1].n : t.length) - c[i].n, o + 4); })) : full('stts', 0, u32(1), u32(t.length), u32(1)),
    video ? full('stss', 0, u32(c.filter((x) => x.key).length), ...c.flatMap((x, i) => (x.key ? [u32(i + 1)] : []))) : Buffer.alloc(0),
    video ? full('stsc', 0, u32(1), u32(1), u32(1), u32(1)) : full('stsc', 0, u32(c.length), table(c.length, 12, (b, o, i) => { b.writeUInt32BE(i + 1, o); b.writeUInt32BE(c[i].size / (2 * t.ch), o + 4); b.writeUInt32BE(1, o + 8); })),
    video ? full('stsz', 0, u32(0), u32(c.length), table(c.length, 4, (b, o, i) => b.writeUInt32BE(c[i].size, o))) : full('stsz', 0, u32(2 * t.ch), u32(t.length)),
    far ? full('co64', 0, u32(c.length), table(c.length, 8, (b, o, i) => b.writeBigUInt64BE(BigInt(c[i].at), o))) : full('stco', 0, u32(c.length), table(c.length, 4, (b, o, i) => b.writeUInt32BE(c[i].at, o))));
  return box('trak', full('tkhd', 0xf, zero(8), u32(id), u32(0), u32(len), zero(8), u16(0), u16(0), u16(video ? 0 : 0x100), u16(0), MATRIX, u32((t.w || 0) * 65536), u32((t.h || 0) * 65536)),
    box('mdia', full('mdhd', 0, zero(8), u32(t.scale), u32(t.length), u16(0x7fff), u16(0)), full('hdlr', 0, str('mhlr'), str(video ? 'vide' : 'soun'), zero(12), Buffer.from([name.length]), name),
      box('minf', video ? full('vmhd', 1, zero(8)) : full('smhd', 0, zero(4)), full('hdlr', 0, str('dhlr'), str('url '), zero(12), zero(1)), url, stbl)), name.length ? box('udta', box('name', name)) : Buffer.alloc(0));
}
function moov(tracks) {
  const l = tracks.filter((t) => t.chunks.length).sort((a, b) => (b.kind === 'video') - (a.kind === 'video')); const dur = Math.max(0, ...l.map((t) => Math.round(t.length / t.scale * SCALE)));
  return box('moov', full('mvhd', 0, zero(8), u32(SCALE), u32(dur), u32(0x10000), u16(0x100), zero(10), MATRIX, zero(24), u32(l.length + 1)), ...l.map((t, i) => trak(i + 1, t, dur)));
}
// Jede Spur: video zählt in Bildern (n = Nummer des Bildes, ausgelassene Bilder verlängern das davor), Ton in Abtastwerten
const mk = (d) => ({ ...d, scale: d.kind === 'video' ? d.fps : RATE, length: 0, chunks: [] });
function note(t, e) { t.chunks.push(e); t.length = t.kind === 'video' ? e.n + 1 : t.length + e.size / (2 * t.ch); }

class Mov {
  static async create(file) { const m = new Mov(); m.file = file; m.h = await fsp.open(file, 'wx'); m.side = await fsp.open(`${file}.teil`, 'w'); m.tracks = []; m.at = HEAD.length; m.q = Promise.resolve(); m.waiting = 0; m.err = null; m.log = []; m.run(() => m.h.writeFile(HEAD)); return m; }
  run(f) { this.q = this.q.then(() => { if (!this.err) return f(); return undefined; }).catch((e) => { this.err = this.err || e; }); }
  track(d) { this.tracks.push(mk(d)); this.log.push(JSON.stringify(d)); return this.tracks.length - 1; }
  add(i, data, { n = 0, key = false } = {}) {
    if (!data.length) return; const e = { at: this.at, size: data.length, n, key }; this.at += data.length; note(this.tracks[i], e); this.log.push(`${i},${e.at},${e.size},${n},${key ? 1 : 0}`); this.waiting += data.length;
    this.run(async () => { await this.h.writeFile(data); this.waiting -= data.length; if (this.log.length > 60) await this.flush(); });
  }
  flush() { const s = this.log.splice(0); return s.length ? this.side.writeFile(`${s.join('\n')}\n`) : undefined; }
  async close() { this.run(() => seal(this.h, this.tracks, this.at)); await this.q; await this.h.close(); await this.side.close(); if (this.err) throw this.err; await fsp.rm(`${this.file}.teil`, { force: true }); return this.at; }
}
async function seal(h, tracks, end) { await h.write(u64(end - HEAD.length + 16), 0, 8, HEAD.length - 8); const m = moov(tracks); await h.write(m, 0, m.length, end); }

// Nach einem Absturz: aus der Begleitdatei fertigstellen, was wirklich auf der Platte angekommen ist
async function repair(file) {
  const tracks = []; const h = await fsp.open(file, 'r+');
  try {
    const { size } = await h.stat(); let end = HEAD.length; const lines = (await fsp.readFile(`${file}.teil`, 'utf8')).split('\n'); lines.pop();
    for (const l of lines) { if (l[0] === '{') { tracks.push(mk(JSON.parse(l))); continue; } const [i, at, n, no, key] = l.split(',').map(Number); if (!(at + n <= size) || !tracks[i]) break; note(tracks[i], { at, size: n, n: no, key: !!key }); end = at + n; }
    if (!tracks.some((t) => t.chunks.length)) throw new Error('leer'); await h.truncate(end); await seal(h, tracks, end);
  } finally { await h.close(); }
  await fsp.rm(`${file}.teil`, { force: true });
}
module.exports = { Mov, repair };
