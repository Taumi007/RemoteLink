// Empfängt die Video-Bereiche des eigenen Servers (H.265/H.264 mit Startcodes) und reiht sie in die
// Zeichenwarteschlange der VNC-Bibliothek ein, damit Kacheln und Video in der richtigen Reihenfolge landen.
import { inOrder } from './sps.js';
export const ENC = 0x524c5631; export const H264 = 1; export const HEVC = 2;
export const COLOR = { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: false };
const hex = (n) => n.toString(16).padStart(2, '0');

// H.265 nur, wenn dieses Gerät es in Hardware dekodiert; H.264 kann auch die Software
let known = null;
export function codecs() {
  if (!known) known = (async () => {
    if (!('VideoDecoder' in window)) return 0;
    const ok = async (c) => (await VideoDecoder.isConfigSupported(c).catch(() => null))?.supported; const big = { codedWidth: 1920, codedHeight: 1080 };
    return ((await ok({ codec: 'avc1.640033', ...big })) ? H264 : 0) | ((await ok({ codec: 'hvc1.1.6.L153.B0', ...big, hardwareAcceleration: 'prefer-hardware' })) ? HEVC : 0);
  })();
  return known;
}
function nals(b, f) { for (let i = 0; i + 3 < b.length; i++) if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) { if (f(i + 3)) return; i += 3; } }
export function codecString(b, codec) {
  let s = '';
  nals(b, (p) => {
    if (codec === H264) { if ((b[p] & 31) === 7) { s = `avc1.${hex(b[p + 1])}${hex(b[p + 2])}${hex(b[p + 3])}`; return true; } return false; }
    if ((b[p] >> 1 & 63) !== 33) return false;
    // profile_tier_level: Fluchtbytes (0,0,3) vorher entfernen
    const o = []; for (let i = p + 3; o.length < 12 && i < b.length; i++) { if (b[i] === 3 && b[i - 1] === 0 && b[i - 2] === 0) continue; o.push(b[i]); }
    let c = 0; const f = (o[1] << 24 | o[2] << 16 | o[3] << 8 | o[4]) >>> 0; for (let i = 0; i < 32; i++) if (f >>> i & 1) c = (c | 1 << (31 - i)) >>> 0;
    const k = o.slice(5, 11); while (k.length && !k[k.length - 1]) k.pop();
    s = `hvc1.${['', 'A', 'B', 'C'][o[0] >> 6]}${o[0] & 31}.${c.toString(16).toUpperCase()}.${o[0] & 32 ? 'H' : 'L'}${o[11]}${k.map((x) => `.${x.toString(16).toUpperCase()}`).join('')}`; return true;
  });
  return s;
}

export class Decoder {
  // fail: Dieses Gerät kommt mit dem Strom nicht zurecht
  constructor(fail) { this.fail = fail; this.dec = null; this.wait = []; this.n = 0; this.miss = 0; this.stats = { frames: 0, bytes: 0, codec: 0, hw: false, w: 0, h: 0 }; }
  reset() { if (this.dec && this.dec.state !== 'closed') this.dec.close(); this.dec = null; for (const p of this.wait.splice(0)) p.done(null); }
  close() { this.reset(); }
  broken(e) { console.log('Video:', this.stats.codec, e.message); this.reset(); this.fail(e); }
  get queue() { return this.dec && this.dec.state === 'configured' ? this.dec.decodeQueueSize : 0; }
  // Gibt einen Platzhalter zurück, der fertig wird, sobald das Bild dekodiert ist
  decode(data, codec, key, fresh, w, h) {
    if (fresh || !this.dec) {
      this.reset(); if (!key) return null; const name = codecString(data, codec); if (!name) { this.broken(new Error('Kopfdaten fehlen')); return null; }
      const dec = new VideoDecoder({ error: (e) => { if (this.dec === dec) this.broken(e); }, output: (f) => { this.miss = 0; const p = this.wait.shift(); if (!p || p.ready) { if (this.late) this.late(f); else f.close(); return; } p.done(f); } });
      this.dec = dec; dec.configure({ codec: name, codedWidth: w, codedHeight: h, optimizeForLatency: true, colorSpace: COLOR, ...(codec === HEVC ? { hardwareAcceleration: 'prefer-hardware' } : {}) });
    }
    if (key && codec === H264) data = inOrder(data);
    const p = { ready: false, frame: null }; p.promise = new Promise((r) => { p.done = (f) => { if (p.ready) return; clearTimeout(p.t); p.frame = f; p.ready = true; r(); }; }); this.wait.push(p);
    // Manche Decoder geben ein Bild erst mit dem nächsten her, manche gar keines: nicht ewig warten
    p.t = setTimeout(() => { p.done(null); if (++this.miss === 20) this.broken(new Error('Der Decoder liefert kein Bild')); }, 300);
    Object.assign(this.stats, { codec, w, h }); this.stats.frames++; this.stats.at = Date.now(); this.stats.bytes += data.length;
    try { this.dec.decode(new EncodedVideoChunk({ timestamp: this.n++ * 1000, type: key ? 'key' : 'delta', data })); } catch (e) { this.broken(e); }
    return p.ready ? null : p;
  }
}

// Die Warteschlange kennt "frame"; hier mit Ausschnitt und Ersatz, falls ein Bild ausfällt
export function hookVideo(r, fail) {
  const d = r._display; const dec = new Decoder(fail);
  d.pending = () => d._renderQ.length > 6 || d._renderQ.some((a) => a.type !== 'frame'); // Videobilder dürfen sich überlappen
  const none = { close() {}, codedWidth: 1e6, codedHeight: 1e6, none: true }; const orig = d.drawImage;
  d.drawImage = function drawImage(img, ...a) {
    if (img === none) return undefined; if (!(img instanceof VideoFrame)) return orig.call(this, img, ...a);
    const [,, w, h, x, y] = a; const c = img.crop; this._drawCtx.drawImage(img, c.x, c.y, c.w, c.h, x, y, w, h); this._damage(x, y, w, h); return undefined;
  };
  r._decoders[ENC] = {
    decodeRect(x, y, w, h, sock) {
      if (sock.rQwait('video', 10)) return false; const n = sock.rQshift32(); const codec = sock.rQshift8(); const fl = sock.rQshift8(); const fw = sock.rQshift16(); const fh = sock.rQshift16();
      if (sock.rQwait('video', n, 10)) return false; const data = sock.rQshiftBytes(n); dec.stats.hw = !!(fl & 4);
      const p = dec.decode(data, codec, !!(fl & 1), !!(fl & 2), fw, fh); if (!p) return true;
      const fin = p.done; p.done = (f) => { if (f) f.crop = { x, y, w, h }; fin(f || none); };
       d.videoFrame(x, y, w, h, p); return true;
    },
  };
  r.addEventListener('disconnect', () => dec.close()); return dec;
}
