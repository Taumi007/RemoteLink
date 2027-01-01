// H.264: Im Kopf des Videos vermerken, dass die Bilder der Reihe nach kommen. Ohne diesen Vermerk halten viele
// Decoder mehrere Bilder zurück, weil noch ein früheres folgen könnte. Unsere Encoder senden keine solchen Bilder.
const ue = (v) => { const b = (v + 1).toString(2); return '0'.repeat(b.length - 1) + b; };
function patch(rbsp) { // ohne NAL-Kopf; null: nichts zu tun oder unbekannt
  const s = Array.from(rbsp, (x) => x.toString(2).padStart(8, '0')).join(''); let p = 0; const u = (n) => { if (p + n > s.length) throw new Error('zu kurz'); const v = parseInt(s.slice(p, p + n) || '0', 2); p += n; return v; };
  const e = () => { let z = 0; while (!u(1)) if (++z > 31) throw new Error('kaputt'); return z ? 2 ** z - 1 + u(z) : 0; }; const se = () => { const k = e(); return k & 1 ? (k + 1) / 2 : -k / 2; };
  const prof = u(8); u(16); e(); let chroma = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(prof)) { chroma = e(); if (chroma === 3) u(1); e(); e(); u(1); if (u(1)) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (u(1)) { let last = 8; let next = 8; for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + se() + 256) % 256; last = next || last; } } }
  e(); const poc = e(); if (poc === 0) e(); else if (poc === 1) { u(1); se(); se(); for (let n = e(); n > 0; n--) se(); }
  const refs = e(); u(1); e(); e(); if (!u(1)) u(1); u(1); if (u(1)) for (let i = 0; i < 4; i++) e();
  const at = p; let head; const tail = `11${ue(0)}${ue(0)}${ue(16)}${ue(16)}${ue(0)}${ue(Math.max(1, refs))}`;
  if (!u(1)) head = `${s.slice(0, at)}1${'0'.repeat(8)}`; else {
    const hrd = () => { const n = e(); u(8); for (let i = 0; i <= n; i++) { e(); e(); u(1); } u(20); };
    if (u(1) && u(8) === 255) u(32); if (u(1)) u(1); if (u(1)) { u(4); if (u(1)) u(24); } if (u(1)) { e(); e(); } if (u(1)) { u(32); u(32); u(1); } const a = u(1); if (a) hrd(); const b = u(1); if (b) hrd(); if (a || b) u(1); u(1);
    const q = p; if (u(1)) { u(1); e(); e(); e(); e(); if (e() === 0) return null; } head = s.slice(0, q);
  }
  let o = `${head}${tail}1`; while (o.length % 8) o += '0'; return Uint8Array.from(o.match(/.{8}/g), (x) => parseInt(x, 2));
}
const raw = (b) => { const o = []; for (let i = 0; i < b.length; i++) if (!(b[i] === 3 && i > 1 && !b[i - 1] && !b[i - 2])) o.push(b[i]); return o; };
const esc = (b) => { const o = []; let z = 0; for (const x of b) { if (z >= 2 && x <= 3) { o.push(3); z = 0; } o.push(x); z = x ? 0 : z + 1; } return o; };
export function inOrder(d) {
  for (let i = 0; i + 4 < d.length && i < 4096; i++) {
    if (d[i] || d[i + 1] || d[i + 2] !== 1 || (d[i + 3] & 31) !== 7) continue; let k = i + 4; while (k + 2 < d.length && !(d[k] === 0 && d[k + 1] === 0 && d[k + 2] <= 1)) k++; if (k + 2 >= d.length) k = d.length;
    let n; try { n = patch(raw(d.subarray(i + 4, k))); } catch { return d; } if (!n) return d; const m = esc(n); const o = new Uint8Array(i + 4 + m.length + d.length - k); o.set(d.subarray(0, i + 4)); o.set(m, i + 4); o.set(d.subarray(k), i + 4 + m.length); return o;
  }
  return d;
}
