// Zeigen und Zeichnen auf einem Bild. Punkte kommen in 0 … 10000, unabhängig von der Größe.
export const COLORS = ['#ff4d3d', '#ffc22e', '#3ddc84', '#4aa8ff', '#ffffff'];
const STAY = 6000; const FADE = 700; const POINT = 1500;
export class Marks {
  constructor(canvas, { rect, empty } = {}) { this.cv = canvas; this.cx = canvas.getContext('2d'); this.rect = rect || (() => ({ x: 0, y: 0, w: canvas.clientWidth, h: canvas.clientHeight })); this.empty = empty; this.lines = new Map(); this.points = new Map(); this.raf = 0; }
  add({ id = 0, name = '', kind, n = 0, col = 0, keep = false, pts = [] }) {
    const t = performance.now();
    if (kind === 'clear') { for (const k of this.lines.keys()) if (k.startsWith(`${id}:`)) this.lines.delete(k); this.points.delete(id); } else if (kind === 'point') { if (pts.length) this.points.set(id, { p: pts.at(-1), t, col, name }); else this.points.delete(id); } else {
      const k = `${id}:${n}`; const l = this.lines.get(k) || { pts: [], col }; l.pts.push(...pts); l.t = t; l.keep = keep; this.lines.set(k, l); while (this.lines.size > 400) this.lines.delete(this.lines.keys().next().value);
    }
    this.kick();
  }
  kick() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
  get count() { return this.lines.size + this.points.size; }
  paint() {
    const { cv, cx } = this; const dpr = window.devicePixelRatio || 1; const W = Math.round(cv.clientWidth * dpr); const H = Math.round(cv.clientHeight * dpr); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, W, H); cx.setTransform(dpr, 0, 0, dpr, 0, 0); const r = this.rect(); const t = performance.now(); const at = ([x, y]) => [r.x + x * r.w / 10000, r.y + y * r.h / 10000]; const wide = Math.max(3, Math.min(9, r.w / 260)); cx.lineCap = cx.lineJoin = 'round'; let move = false;
    for (const [k, l] of this.lines) {
      const a = l.keep ? 1 : 1 - Math.max(0, t - l.t - STAY) / FADE; if (a <= 0) { this.lines.delete(k); continue; } if (!l.keep) move = true; cx.globalAlpha = a; cx.beginPath(); l.pts.forEach((p, i) => { const [x, y] = at(p); if (i) cx.lineTo(x, y); else { cx.moveTo(x, y); cx.lineTo(x + 0.01, y); } });
      cx.strokeStyle = 'rgb(0 0 0 / .45)'; cx.lineWidth = wide + 2.5; cx.stroke(); cx.strokeStyle = COLORS[l.col] || COLORS[0]; cx.lineWidth = wide; cx.stroke();
    }
    for (const [k, p] of this.points) {
      const age = t - p.t; if (age > POINT) { this.points.delete(k); continue; } move = true; const [x, y] = at(p.p); const c = COLORS[p.col] || COLORS[0]; const beat = (t % 900) / 900; cx.globalAlpha = Math.min(1, (POINT - age) / 400);
      cx.beginPath(); cx.arc(x, y, 5, 0, 7); cx.fillStyle = c; cx.fill(); cx.lineWidth = 1.5; cx.strokeStyle = 'rgb(0 0 0 / .5)'; cx.stroke(); cx.globalAlpha *= 1 - beat * 0.7; cx.beginPath(); cx.arc(x, y, 12 + beat * 14, 0, 7); cx.lineWidth = 3.5; cx.strokeStyle = c; cx.stroke();
    }
    cx.globalAlpha = 1; if (this.count) { if (move) this.kick(); } else this.empty?.();
  }
}
