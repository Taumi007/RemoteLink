// Spielemodus: ganzes Bild als Video über einen eigenen Kanal, sofort gezeichnet, mit Messwerten je Bild.
// Die VNC-Verbindung läuft darunter weiter: Tastatur, Zeigerform, absolute Maus. Ihr Bild ruht.
import { Decoder } from './video.js'; import { Pads } from './pads.js'; import { el, toast } from './dom.js'; import { PARTS, summary, verdict, advice } from './gamestat.js';
import { Wheel } from './keymap.js';
const enc = new TextEncoder(); const now = () => performance.timeOrigin + performance.now(); const num = (x, d = 1) => x.toLocaleString('de-AT', { minimumFractionDigits: d, maximumFractionDigits: d });
// Rahmen: 8 Byte Ankunftszeit (Hauptprozess), 1 Byte Art, Rest
function head(d) { const v = new DataView(d.buffer, d.byteOffset); const f = v.getUint8(14); return { at: v.getFloat64(0), n: v.getUint32(9), codec: v.getUint8(13), key: !!(f & 1), fresh: !!(f & 2), hw: !!(f & 4), still: !!(f & 8), w: v.getUint16(15), h: v.getUint16(17), shown: v.getFloat64(19), wait: v.getFloat32(27), conv: v.getFloat32(31), enc: v.getFloat32(35), out: v.getFloat64(39), data: d.subarray(47) }; }
const json = (d) => JSON.parse(new TextDecoder().decode(d.subarray(9)));
export const mask = (video, can, bad = 0) => { const m = (video === 'h264' ? can & 1 : video === 'h265' ? can & 2 : can) & ~bad; return m || can & 1; };

export class Game {
  constructor({ rfb, wish, pic, open, close, send, note, fail, bad, key }) {
    Object.assign(this, { rfb, pic, close, note, fail, bad, key }); this.raw = send; this.id = `g${crypto.randomUUID()}`; this.on = false; this.dead = false; this.info = null; this.frames = []; this.clock = null; this.stat = {}; this.times = []; this.seen = 0;
    this.cv = document.createElement('canvas'); this.cv.className = 'macvideo game'; this.cv.hidden = true; document.querySelector('#screen').append(this.cv); this.cx = this.cv.getContext('2d', { alpha: false, desynchronized: true });
    this.got = 0; this.born = now(); this.watch = setInterval(() => this.check(), 1000); this.mk(); this.pads = new Pads((d) => this.send(d), note); this.mouse = new Grab(this); queueMicrotask(() => open(this.id, wish));
  }
  // Ein Bild, das später kam als erwartet, ist immer noch das neueste
  paint(f, w, h) { if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; } this.cx.drawImage(f, 0, 0, w, h); f.close(); if (!this.on) { this.on = true; this.cv.hidden = false; } this.place(); const t = now(); this.seen++; this.times.push(t); while (this.times[0] < t - 1000) this.times.shift(); return t; }
  // Nie still stehen bleiben: Kommt nach ein paar Sekunden kein Bild zustande, anderer Codec oder zurück zum normalen Bild
  check() {
    if (this.dead || this.seen || document.hidden) { if (this.seen) clearInterval(this.watch); return; } const t = now() - Math.max(this.born, this.first || 0); if (t < (this.got ? 4000 : 20000)) return; console.log('Spielemodus ohne Bild:', this.state());
    if (this.got && this.dec.stats.codec === 2 && this.bad(2)) { this.born = now(); return; } const w = this.state(); this.stop(); this.fail(`Der Spielemodus zeigt hier kein Bild, darum läuft wieder das normale. (${w})`);
  }
  state() { const i = this.info; return `${i ? `${i.w}×${i.h} ${i.codec === 2 ? 'H.265' : 'H.264'}, ${i.name}${i.gpu ? ', Grafikkarte' : `, Prozessor: ${i.why || ''}`}` : 'keine Antwort vom PC'}; ${this.got} Bilder angekommen, ${this.seen} gezeigt`; }
  mk() { this.dec = new Decoder((e) => { const c = this.dec.stats.codec; if (!this.dead && !this.bad(c)) { this.stop(); this.fail(`Dieses Gerät kommt mit dem Video nicht zurecht: ${e.message}`); } }); this.dec.late = (f) => { if (this.dead) f.close(); else this.paint(f, this.dec.stats.w, this.dec.stats.h); }; }
  get stats() { return this.dec.stats; }
  send(d) { if (!this.dead) this.raw(this.id, d instanceof Uint8Array ? d : enc.encode(JSON.stringify(d))); }
  set(wish, pic) { this.pic = pic; this.send({ op: 'wish', wish }); }
  event(ev, d) {
    if (this.dead) return; if (ev === 'fail') { this.stop(); this.fail(d.message, d.code); } else if (ev === 'close') { this.stop(); this.fail('', 'lost'); } else if (ev === 'clock') this.clock = d; else if (ev === 'data') { if (d[8] === 1) this.frame(d); else if (d[8] === 0) this.msg(json(d)); }
  }
  msg(m) {
    if (m.info) { this.info = { ...m.info, kbit: m.kbit }; this.frames = []; } else if (m.stat) { this.stat = m.stat; if (this.info) this.info.kbit = m.stat.kbit; } else if ('cursor' in m) this.mouse.remote(m.cursor); else if (m.rumble) this.pads.rumble(m.rumble);
    else if (m.pad) this.pad(m.pad); else if (m.error) { this.stop(); this.fail(`Der Spielemodus ist dort nicht möglich: ${m.error}`); }
  }
  pad(why) { if (why !== 'treiber') this.note(`Controller: ${why}`); else this.onDriver?.(); }
  frame(d) {
    const t = now(); const f = head(d); if (!this.got++) this.first = t; this.dec.stats.hw = f.hw; const p = this.dec.decode(f.data, f.codec, f.key, f.fresh, f.w, f.h); const late = this.dec.queue > 3; // nur was der Decoder noch gar nicht angefasst hat; Zurückgehaltenes braucht Nachschub
    const ack = () => this.send({ op: 'ack' });
    if (!p) { ack(); if (!this.dead && !f.key) this.send({ op: 'key' }); return; } if (!late) ack();
    p.promise.then(() => {
      if (late) ack(); if (this.dead || !p.frame) { p.frame?.close(); return; } const t2 = now();
      const t3 = this.paint(p.frame, f.w, f.h); if (f.still || !this.clock) return;
      const srv = f.out + this.clock.off; this.frames.push({ wait: f.wait, conv: f.conv, enc: f.enc, net: Math.max(0, f.at - srv), ipc: Math.max(0, t - f.at), dec: t2 - t, draw: t3 - t2 }); if (this.frames.length > 400) this.frames.shift();
    });
  }
  // Über das VNC-Bild legen, das darunter Maus und Tastatur annimmt
  place() { const c = this.rfb._canvas.getBoundingClientRect(); const b = this.cv.parentElement.getBoundingClientRect(); const s = this.cv.style; const v = [c.left - b.left, c.top - b.top, c.width, c.height].map((x) => `${x}px`); ['left', 'top', 'width', 'height'].forEach((k, i) => { if (s[k] !== v[i]) s[k] = v[i]; }); }
  live() { const t = now(); while (this.times.length && this.times[0] < t - 1000) this.times.shift(); return { ...this.stat, fps: this.times.length }; }
  stop() { if (this.dead) return; clearInterval(this.watch); this.pads.stop(); this.mouse.stop(); this.dead = true; this.dec.close(); this.cv.remove(); this.close(this.id); }
}

// Maus einfangen: Versteckt das Spiel den Zeiger, zählen nur noch Bewegungen, nicht mehr die Stelle
class Grab {
  constructor(g) {
    this.g = g; this.hidden = false; this.held = 0; this.dx = 0; this.dy = 0; this.off = false; this.wh = new Wheel(/Mac/.test(navigator.platform)); this.c = g.rfb._canvas; const o = { capture: true }; this.un = []; const at = (t, n, f) => { t.addEventListener(n, f, o); this.un.push(() => t.removeEventListener(n, f, o)); };
    for (const n of ['mousemove', 'mousedown', 'mouseup', 'wheel', 'click', 'auxclick', 'contextmenu', 'pointermove', 'pointerdown', 'pointerup']) at(window, n, (e) => this.ev(e)); at(document, 'pointerlockchange', () => this.change());
    at(this.c, 'mousedown', () => { if (this.want() && !this.locked) this.lock(); }); at(window, 'keydown', (e) => { if (e.ctrlKey && e.altKey && e.code === 'KeyM') { e.preventDefault(); e.stopImmediatePropagation(); this.toggle(); } });
  }
  get locked() { return document.pointerLockElement === this.c; }
  want() { return !this.g.dead && !this.g.rfb.viewOnly && (this.forced || (this.hidden && !this.off)); }
  remote(shown) { clearTimeout(this.t); if (shown) { this.hidden = false; this.off = false; if (!this.forced) this.free(); } else this.t = setTimeout(() => { this.hidden = true; if (document.hasFocus()) this.lock(); }, 250); }
  toggle() { if (this.locked || this.forced) { this.forced = false; this.off = true; this.free(); } else { this.forced = true; this.off = false; this.lock(); } }
  async lock() { if (!this.want() || this.locked || this.busy) return; this.busy = true; try { await this.c.requestPointerLock({ unadjustedMovement: true }).catch((e) => { if (e.name === 'NotSupportedError') return this.c.requestPointerLock(); throw e; }); } catch { /* beim nächsten Klick */ } this.busy = false; }
  free() { if (this.locked) { this.own = true; document.exitPointerLock(); } }
  change() {
    if (this.locked) { this.own = false; if (!this.told) { this.told = true; toast('Maus gefangen. Freigeben: Strg+Alt+M', 3500); } return; } if (this.held) { this.held = 0; this.push(0, 0); }
    // Esc löst im Browser die Maus; das Spiel soll die Taste trotzdem bekommen und die Maus behalten
    if (!this.own && document.hasFocus() && this.want()) { this.g.key('Escape'); this.re = setTimeout(() => this.lock(), 1300); } this.own = false;
  }
  push(x, y, wx = 0, wy = 0) { const b = new DataView(new ArrayBuffer(11)); b.setUint8(0, 1); b.setInt16(1, this.held); [x, y, wx, wy].forEach((v, i) => b.setInt16(3 + 2 * i, Math.max(-32768, Math.min(32767, Math.round(v))))); this.g.send(new Uint8Array(b.buffer)); }
  ev(e) {
    if (!this.locked) return; e.preventDefault(); e.stopImmediatePropagation(); if (e.type === 'mousemove') { const s = this.scale || 1; this.dx += e.movementX * s; this.dy += e.movementY * s; const x = Math.trunc(this.dx); const y = Math.trunc(this.dy); this.dx -= x; this.dy -= y; if (x || y) this.push(x, y); } else if (e.type === 'mousedown' || e.type === 'mouseup') { const b = [1, 2, 4, 128, 256][e.button] || 0; if (e.type === 'mousedown') this.held |= b; else this.held &= ~b; this.push(0, 0); } else if (e.type === 'wheel') { const [x, y] = this.wh.add(e.deltaX, e.deltaY, e.deltaMode); if (x || y) this.push(0, 0, x, y); }
  }
  stop() { clearTimeout(this.t); clearTimeout(this.re); this.forced = false; this.free(); for (const u of this.un) u(); }
}

// ---- Messwerte einblenden ----
const title = (i) => `${i.w}×${i.h} · ${i.codec === 2 ? 'H.265' : 'H.264'}`;
export function text(g) {
  const i = g.info; const s = summary(g.frames); const c = g.live(); return [`RemoteLink Spielemodus: ${title(i)}, höchstens ${i.fps} Bilder/s (Monitor ${i.hz} Hz), ${num(i.kbit / 1000, 0)} Mbit/s eingestellt`, `Encoder: ${i.name}; ${i.gpu ? 'bleibt auf der Grafikkarte' : `über den Prozessor (${i.why || 'kein Hardware-Encoder'})`}`,
    `Hier: ${c.fps} Bilder/s, ${num((c.bytes || 0) * 8 / 1e6)} Mbit/s, dort gezeichnet ${c.composed ?? '?'}, ausgelassen ${c.skips ?? 0}`, `Laufzeit hin und zurück: ${num(g.clock?.rtt || 0)} ms`, ...PARTS.map(([k, t]) => `${t}: ${num(s[k])} ms`), `Zusammen: ${num(s.total)} ms (selten bis ${num(s.worst)} ms)`, ...verdict(s, i, c)].join('\n');
}
export function panel(get, { copy, analyse, close }) {
  const box = el('div', { id: 'gstat' }); let b = null; const row = (t) => { const v = el('b'); const f = el('i'); return { r: el('div', { class: 'gr' }, el('span', {}, t), el('div', { class: 'gb' }, f), v), v, f }; };
  const draw = () => {
    const g = get(); if (!g || !g.info || !g.frames.length) { b = null; box.replaceChildren(el('div', { class: 'dim' }, g ? 'Warte auf bewegte Bilder …' : 'Messwerte gibt es nur im Spielemodus.'), g && el('div', { class: 'dim' }, g.state()), el('div', { class: 'row' }, g && el('button', { class: 'flat', onclick: () => copy(`RemoteLink Spielemodus: ${get()?.state()}`) }, 'Kopieren'), el('button', { class: 'flat', onclick: close }, 'Schließen'))); return; }
    if (!b) { b = { h: el('b'), sub: el('div', { class: 'dim' }), rows: PARTS.map(([, t]) => row(t)), sum: el('div', { class: 'gsum' }), say: el('div') }; box.replaceChildren(b.h, b.sub, ...b.rows.map((x) => x.r), b.sum, b.say, el('div', { class: 'row wrap' }, el('button', { class: 'flat', onclick: () => copy(text(get())) }, 'Kopieren'), el('button', { class: 'flat', onclick: analyse }, 'Analyse …'), el('button', { class: 'flat', onclick: close }, 'Schließen'))); }
    const s = summary(g.frames); const c = g.live(); const i = g.info; b.h.textContent = `${c.fps} Bilder/s · ${num((c.bytes || 0) * 8 / 1e6)} Mbit/s`; b.sub.textContent = `${title(i)} · ${i.gpu ? 'auf der Grafikkarte' : i.hw ? 'Hardware' : 'Prozessor'} · Netz ${num(g.clock?.rtt || 0)} ms`; const top = Math.max(4, ...PARTS.map(([k]) => s[k]));
    PARTS.forEach(([k], n) => { b.rows[n].v.textContent = num(s[k]); b.rows[n].f.style.width = `${s[k] / top * 100}%`; }); b.sum.textContent = `Zusammen ${num(s.total)} ms, selten bis ${num(s.worst)} ms. Dazu kommen Monitor und Maus hier.`; b.say.replaceChildren(...verdict(s, i, c).map((t) => el('p', {}, t)));
  };
  draw(); const t = setInterval(draw, 500); box.stop = () => { clearInterval(t); box.remove(); }; return box;
}

// ---- Analyse: Höchstwerte von Leitung, Encoder und Decoder ----
const hzHere = () => new Promise((r) => { const l = []; const f = (t) => { l.push(t); if (l.length < 40) requestAnimationFrame(f); else r(Math.round(1000 / ((l[39] - l[9]) / 30))); }; requestAnimationFrame(f); });
// Spielt die Bilder des Encoders so schnell wie möglich ab
async function decodeMax(clip) {
  let n = 0; let err = null; const d = new Decoder((e) => { err = e; }); const first = clip.findIndex((f) => f.key); if (first < 0) return 0; const l = clip.slice(first); let t = 0; const run = (f, k) => { const p = d.decode(f.data, f.codec, f.key, k === 0, f.w, f.h); return p && p.promise.then(() => { if (p.frame) { n++; p.frame.close(); } }); };
  await run(l[0], 0); t = performance.now(); n = 0; const open = []; for (let k = 1; k < l.length && !err; k++) { open.push(run(l[k], k)); if (open.length >= 4) await open.shift(); } await Promise.all(open); const s = (performance.now() - t) / 1000; d.close(); return err || n < l.length / 2 ? 0 : n / s;
}
export class Bench {
  constructor({ wish, open, close, send, step, done }) { Object.assign(this, { close, step, done }); this.id = `b${crypto.randomUUID()}`; this.send = (o) => send(this.id, enc.encode(JSON.stringify(o))); this.r = { cases: [], video: 'VideoDecoder' in window }; this.q = Promise.resolve(); hzHere().then((h) => { this.r.here = h; open(this.id, wish); }); step('Verbindung wird gemessen …'); }
  event(ev, d) { if (ev === 'data') this.q = this.q.then(() => this.data(d)).catch((e) => this.end(e.message)); else if (ev === 'fail') this.end(d.message); else if (ev === 'net') Object.assign(this.r, d); else if (ev === 'close') this.q = this.q.then(() => this.end(this.ok ? '' : 'Die Verbindung ist abgerissen.')); }
  async data(d) {
    if (this.over) return; if (d[8] === 1) { const f = head(d); f.data = f.data.slice(); this.clip.push(f); if (this.clip.length === this.need) await this.play(); return; }
    const m = json(d); if (m.step) { this.r.hz = m.hz; this.r.monH = m.h; } else if (m.net) { this.r.crypt = m.crypt; this.step('Encoder und Decoder werden gemessen …'); this.send({}); } else if (m.enc) { this.cur = m.enc; this.clip = []; this.need = m.frames; this.step(`${m.enc.w}×${m.enc.h} mit ${m.enc.codec === 2 ? 'H.265' : 'H.264'} …`); if (!m.frames) await this.play(); } else if (m.done) { this.ok = true; this.end(''); }
  }
  async play() { const dec = this.need ? await decodeMax(this.clip) : 0; this.r.cases.push({ ...this.cur, dec, full: this.cur.h === this.r.monH }); this.send({}); }
  end(err) { if (this.over) return; this.over = true; this.close(this.id); this.done(err, this.r); }
  stop() { this.over = true; this.close(this.id); }
}
export function report(r, hz) {
  const best = advice({ ...r, hz }); const g = r.mbit / 1000; const L = [['Leitung samt Verschlüsselung', g >= 1 ? `${num(g)} Gbit/s` : `${num(r.mbit, 0)} Mbit/s`], ['Laufzeit hin und zurück', `${num(r.rtt)} ms`], ['Verschlüsselung allein', `${num(r.crypt)} GB/s, also ${num(0.1 / r.crypt, 3)} ms für ein Bild mit 100 kB`], ['Monitor dort', hz ? `${hz} Hz` : '?'], ['Monitor hier', `${r.here} Hz`]];
  const T = r.cases.map((c) => [`${c.w}×${c.h} ${c.codec === 2 ? 'H.265' : 'H.264'}`, c.err ? 'geht nicht' : `${num(c.fps, 0)} Bilder/s (${num(c.ms)} ms)`, c.dec ? `${num(c.dec, 0)} Bilder/s` : 'geht nicht', c.err ? '' : c.gpu ? 'Grafikkarte' : c.hw ? 'Hardware, Umrechnen am Prozessor' : 'Prozessor', c.name || '']);
  const say = []; if (best) { const fps = Math.min(best.can, hz || best.can); say.push(`Am besten: ${best.w}×${best.h} mit ${best.codec === 2 ? 'H.265' : 'H.264'}, bis etwa ${fps} Bilder/s.`); if (best.can < (hz || 60)) say.push(best.fps < best.dec ? 'Die Grenze ist der Encoder des anderen PCs.' : 'Die Grenze ist der Decoder dieses Geräts.'); else say.push(`Encoder und Decoder schaffen mehr, als der Monitor dort zeigt (${hz} Hz).`); } if (r.mbit > 400) say.push('Die Leitung ist nicht die Grenze: Auch sehr gutes Video braucht selten mehr als 200 Mbit/s.'); else if (r.mbit < 60) say.push('Die Leitung ist knapp. Eine kleinere Auflösung oder Datenrate hilft.');
  return { lines: L, table: T, say, best, text: ['RemoteLink Analyse', ...L.map((x) => x.join(': ')), ...T.map((x) => `${x[0]}: Kodieren ${x[1]}, Dekodieren ${x[2]}; ${x[3]} ${x[4]}`), ...say].join('\n') };
}
