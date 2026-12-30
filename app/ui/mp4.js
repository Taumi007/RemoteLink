// Winziger fMP4-Schreiber: ein Kopf je Spur, danach ein Stück je Bild bzw. Tonpaket.
const u8 = (...n) => Uint8Array.from(n); const u16 = (n) => u8(n >> 8 & 255, n & 255); const u32 = (n) => u8(n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255);
const u64 = (n) => join([u32(Math.floor(n / 2 ** 32)), u32(n >>> 0)]); const str = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0)); const zero = (n) => new Uint8Array(n);
function join(l) { const o = new Uint8Array(l.reduce((a, b) => a + b.length, 0)); let p = 0; for (const x of l) { o.set(x, p); p += x.length; } return o; }
const box = (t, ...c) => { const b = join(c); return join([u32(b.length + 8), str(t), b]); };
const full = (t, v, f, ...c) => box(t, u32(((v << 24) | f) >>> 0), ...c);
const matrix = join([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));

function init(scale, video, entry) {
  const { width = 0, height = 0 } = video || {};
  return join([box('ftyp', str('isom'), u32(0x200), str('isomiso6mp41')), box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(scale), u32(0), u32(0x10000), u16(0x100), zero(10), matrix, zero(24), u32(2)),
    box('trak',
      full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(0), zero(8), u16(0), u16(0), u16(video ? 0 : 0x100), u16(0), matrix, u32(width * 65536), u32(height * 65536)),
      box('mdia', full('mdhd', 0, 0, u32(0), u32(0), u32(scale), u32(0), u16(0x55c4), u16(0)),
        full('hdlr', 0, 0, u32(0), str(video ? 'vide' : 'soun'), zero(12), str('RemoteLink'), u8(0)),
        box('minf', video ? full('vmhd', 0, 1, zero(8)) : full('smhd', 0, 0, zero(4)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
          box('stbl', full('stsd', 0, 0, u32(1), entry), full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0), u32(0)), full('stco', 0, 0, u32(0)))))),
    box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0))))]);
}
export const videoInit = (width, height, avcC) => init(90000, { width, height }, box('avc1', zero(6), u16(1), zero(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1), zero(32), u16(24), u16(0xffff), box('avcC', new Uint8Array(avcC))));
export const audioInit = (skip = 312) => init(48000, null, box('Opus', zero(6), u16(1), zero(8), u16(2), u16(16), u32(0), u32(48000 * 65536), box('dOps', u8(0, 2), u16(skip), u32(48000), u16(0), u8(0))));
let seq = 0;
export function fragment(time, duration, key, data) {
  const traf = (off) => box('moof', full('mfhd', 0, 0, u32(++seq)), box('traf', full('tfhd', 0, 0x20000, u32(1)), full('tfdt', 1, 0, u64(time)), full('trun', 0, 0x701, u32(1), u32(off), u32(duration), u32(data.length), u32(key ? 0x2000000 : 0x1010000))));
  const n = traf(0).length; return join([traf(n + 8), u32(data.length + 8), str('mdat'), data]);
}
