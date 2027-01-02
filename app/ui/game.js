// Spielemodus: ganzes Bild als Video über einen eigenen Kanal, sofort gezeichnet, mit Messwerten je Bild.
// Die VNC-Verbindung läuft darunter weiter: Tastatur, Zeigerform, absolute Maus. Ihr Bild ruht.
import { Decoder, COLOR } from './video.js'; import { Pads } from './pads.js'; import { el, toast } from './dom.js'; import { PARTS, CODEC, summary, verdict, advice, rate, speed, tight, inputSummary, hitches, hitchText, Load, Beat, beatText } from './gamestat.js';
import { Wheel } from './keymap.js';
// Die Uhren von Fenster und Hauptprogramm gehen nicht gleich (Schlaf, Uhr nachgestellt): Abstand messen, die schnellste Antwort zählt
let skew = 0; async function sync() { let best = 1e9; for (let i = 0; i < 9; i++) { const a = now(); const m = await window.api.call('now').catch(() => NaN); const b = now(); if (b - a < best && m) { best = b - a; skew = m - (a + b) / 2; } } return skew; }
const enc = new TextEncoder(); const now = () => performance.timeOrigin + performance.now(); const num = (x, d = 1) => x.toLocaleString('de-AT', { minimumFractionDigits: d, maximumFractionDigits: d });
// Rahmen: 8 Byte Ankunftszeit (Hauptprozess), 1 Byte Art, Rest
function head(d) { const v = new DataView(d.buffer, d.byteOffset); const f = v.getUint8(14); return { at: v.getFloat64(0) - skew, n: v.getUint32(9), codec: v.getUint8(13), key: !!(f & 1), fresh: !!(f & 2), hw: !!(f & 4), still: !!(f & 8), w: v.getUint16(15), h: v.getUint16(17), shown: v.getFloat64(19), wait: v.getFloat32(27), conv: v.getFloat32(31), enc: v.getFloat32(35), out: v.getFloat64(39), data: d.subarray(47) }; }
const json = (d) => JSON.parse(new TextDecoder().decode(d.subarray(9)));
export const mask = (video, can, bad = 0) => { const raw = { raw: 4, raw12: 8 }[video] || 0; const m = (raw ? can | raw : video === 'h264' ? can & 1 : video === 'h265' ? can & 2 : can) & ~bad; return m || can & 1; };

export class Game {
  constructor({ rfb, wish, pic, open, close, send, note, fail, bad, key }) {
    Object.assign(this, { rfb, pic, close, note, fail, bad, key }); this.raw = send; this.id = `g${crypto.randomUUID()}`; this.on = false; this.dead = false; this.info = null; this.frames = []; this.clock = null; this.stat = {}; this.times = []; this.seen = 0;
    this.cv = document.createElement('canvas'); this.cv.className = 'macvideo game'; this.cv.hidden = true; document.querySelector('#screen').append(this.cv); this.cx = this.cv.getContext('2d', { alpha: false, desynchronized: true });
    this.beat = new Beat(); const tick = (t) => { if (this.dead) return; this.beat.raf(performance.timeOrigin + t); requestAnimationFrame(tick); }; requestAnimationFrame(tick); this.got = 0; this.born = now(); this.watch = setInterval(() => this.check(), 1000); sync(); this.syn = setInterval(sync, 10000); this.mk(); this.pads = new Pads((d) => this.send(d), note); this.mouse = new Grab(this); queueMicrotask(() => open(this.id, wish));
  }
  // Ein Bild, das später kam als erwartet, ist immer noch das neueste
  paint(f, w, h, m) { if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; } this.cx.drawImage(f, 0, 0, w, h); const t = now(); if (this.probing) this.probing.look(f, w, h, t, m); f.close(); if (!this.on) { this.on = true; this.cv.hidden = false; } this.place(); this.seen++; this.times.push(t); while (this.times[0] < t - 1000) this.times.shift(); return t; }
  // Nie still stehen bleiben: Kommt nach ein paar Sekunden kein Bild zustande, anderer Codec oder zurück zum normalen Bild
  check() {
    if (this.dead || this.seen || document.hidden) { if (this.seen) clearInterval(this.watch); return; } const t = now() - Math.max(this.born, this.first || 0); if (t < (this.got ? 4000 : 20000)) return; console.log('Spielemodus ohne Bild:', this.state());
    const c = this.info?.codec; if (this.got && c > 1 && this.bad(c)) { this.born = now(); return; } const w = this.state(); this.stop(); this.fail(`Der Spielemodus zeigt hier kein Bild, darum läuft wieder das normale. (${w})`);
  }
  state() { const i = this.info; return `${i ? `${i.w}×${i.h} ${CODEC[i.codec]}, ${i.name}${i.gpu ? ', Grafikkarte' : i.codec < 4 ? `, Prozessor: ${i.why || ''}` : ''}` : 'keine Antwort vom PC'}; ${this.got} Bilder angekommen, ${this.seen} gezeigt`; }
  mk() { this.dec = new Decoder((e) => { const c = this.dec.stats.codec; if (!this.dead && !this.bad(c)) { this.stop(); this.fail(`Dieses Gerät kommt mit dem Video nicht zurecht: ${e.message}`); } }); this.dec.late = (f) => { if (this.dead) f.close(); else this.paint(f, this.dec.stats.w, this.dec.stats.h); }; }
  get stats() { return this.dec.stats; }
  send(d) { if (!this.dead) this.raw(this.id, d instanceof Uint8Array ? d : enc.encode(JSON.stringify(d))); }
  // Solange der Kanal noch aufgeht, käme ein neuer Wunsch nicht an
  set(wish, pic) { this.pic = pic; if (this.info) this.send({ op: 'wish', wish }); else this.later = wish; }
  event(ev, d) {
    if (this.dead) return; if (ev === 'fail') { this.stop(); this.fail(d.message, d.code); } else if (ev === 'close') { this.stop(); this.fail('', 'lost'); } else if (ev === 'clock') this.clock = { ...d, off: d.off - skew }; else if (ev === 'data') { if (d[8] === 1) this.frame(d); else if (d[8] === 0) this.msg(json(d)); }
  }
  msg(m) {
    if (m.info) { this.info = { ...m.info, kbit: m.info.codec >= 4 ? m.info.need * 1000 : m.kbit, links: { here: this.links?.here || 0, there: m.info.link || 0 } }; this.frames = []; this.flow = []; this.told = false; this.slow = 0; this.load = new Load(); this.least = null; this.count = 0; this.onInfo?.(this.info); if (this.later) { this.send({ op: 'wish', wish: this.later }); this.later = null; } } else if (m.probe || m.hit || m.probeErr) this.probing?.msg(m); else if (m.stat) { this.stat = m.stat; if (this.info && this.info.codec < 4) this.info.kbit = m.stat.kbit; } else if ('cursor' in m) this.mouse.remote(m.cursor); else if (m.rumble) this.pads.rumble(m.rumble);
    else if (m.pad) this.pad(m.pad); else if (m.error) { this.stop(); this.fail(`Der Spielemodus ist dort nicht möglich: ${m.error}`); }
  }
  pad(why) { if (why !== 'treiber') this.note(`Controller: ${why}`); else this.onDriver?.(); }
  frame(d) {
    const t = now(); const f = head(d); if (!this.got++) this.first = t; this.dec.stats.hw = f.hw; if (f.codec >= 4) { this.rawFrame(f, t); return; } const late = this.behind(f.fresh) || this.dec.queue > 3; const p = this.dec.decode(f.data, f.codec, f.key, f.fresh, f.w, f.h);
    const ack = () => this.send({ op: 'ack' });
    if (!p) { ack(); if (!this.dead && !f.key) this.send({ op: 'key' }); return; } if (!late) ack();
    p.promise.then(() => {
      if (late) ack(); if (this.dead || !p.frame) { p.frame?.close(); return; } const t2 = now();
      const t3 = this.paint(p.frame, f.w, f.h, { f, t, t2 }); this.held(t2 - t, f.still); const a = f.still ? '' : this.load?.add(t2 - t, this.info?.fps || 60, this.least || 0, t2); if (a) this.send({ op: a }); this.pace(f, t3); if (f.still || !this.clock) return;
      this.beat.paint(t3, f.out - f.enc - f.conv - (this.info?.gpu ? 0 : f.wait)); /* über den Prozessor dauert schon das Abholen, auf der Grafikkarte heißt wait nur, wie alt das Bild war */ const o = this.beat.order(this.info?.fps || 60, t3); if (o) this.send({ op: 'beat', ...o }); const srv = f.out + this.clock.off; this.frames.push({ wait: f.wait, conv: f.conv, enc: f.enc, net: Math.max(0, f.at - srv), ipc: Math.max(0, t - f.at), dec: t2 - t, draw: t3 - t2 }); if (this.frames.length > 400) this.frames.shift();
    });
  }
  // Liegt noch ein Bild unfertig im Decoder, wird dieses erst bestätigt, wenn es fertig ist: So schickt der Server nicht schneller,
  // als hier dekodiert wird. Manche Decoder behalten immer ein Bild, bis das nächste kommt. Das zählt nicht.
  behind(fresh) { if (fresh) { this.least = null; this.count = 0; } const n = this.dec.wait.length; if (++this.count > 5) this.least = Math.min(this.least ?? n, n, 2); return this.count > 5 && n > this.least; }
  // Gibt der Decoder ein Bild erst mit dem nächsten her, soll der Server schneller eines nachschieben
  held(ms, still) { if (still || this.told) return; this.slow = Math.max(0, (this.slow || 0) + (ms > 30 ? 2 : -1)); if (this.slow >= 6) { this.told = true; this.send({ op: 'hold' }); } }
  pace(f, paint) { this.flow.push({ shown: f.shown, out: f.out, at: f.at, paint, still: f.still }); while (this.flow[0].paint < paint - 20000) this.flow.shift(); }
  // Unkomprimiert: nichts zu dekodieren, gleich zeichnen
  rawFrame(f, t) {
    Object.assign(this.dec.stats, { codec: f.codec, w: f.w, h: f.h }); let v; try { v = picture(f); } catch (e) { this.stop(); this.fail(`Dieses Gerät kommt mit unkomprimierten Bildern nicht zurecht: ${e.message}`); return; }
    const t2 = now(); const t3 = this.paint(v, f.w, f.h, { f, t, t2 }); this.send({ op: 'ack' }); this.pace(f, t3); if (f.still || !this.clock) return; this.frames.push({ wait: f.wait, conv: f.conv, enc: 0, net: Math.max(0, f.at - f.out - this.clock.off), ipc: Math.max(0, t - f.at), dec: t2 - t, draw: t3 - t2 }); if (this.frames.length > 400) this.frames.shift();
  }
  // Eingabe messen: Klicks auf ein kleines Messfenster dort, bis der Farbwechsel hier gezeichnet ist
  measure(step) { if (this.probing) return this.probing.promise; this.probing = new Probe(this, step); return this.probing.promise.finally(() => { this.probing = null; }); }
  // Über das VNC-Bild legen, das darunter Maus und Tastatur annimmt
  place() { const c = this.rfb._canvas.getBoundingClientRect(); const b = this.cv.parentElement.getBoundingClientRect(); const s = this.cv.style; const v = [c.left - b.left, c.top - b.top, c.width, c.height].map((x) => `${x}px`); ['left', 'top', 'width', 'height'].forEach((k, i) => { if (s[k] !== v[i]) s[k] = v[i]; }); }
  live() { const t = now(); while (this.times.length && this.times[0] < t - 1000) this.times.shift(); return { ...this.stat, fps: this.times.length }; }
  stop() { if (this.dead) return; clearInterval(this.watch); clearInterval(this.syn); this.pads.stop(); this.mouse.stop(); this.probing?.end('Die Messung wurde abgebrochen.'); this.dead = true; this.dec.close(); this.cv.remove(); this.close(this.id); }
}

// Ein unkomprimiertes Bild als VideoFrame, damit die Grafikkarte das Umrechnen übernimmt
let rawN = 0; export const picture = (f) => new VideoFrame(f.data, { format: f.codec === 4 ? 'BGRX' : 'NV12', codedWidth: f.w, codedHeight: f.h, timestamp: rawN++ * 1000, ...(f.codec === 4 ? {} : { colorSpace: COLOR }) });

class Probe {
  constructor(g, step = () => {}) {
    Object.assign(this, { g, step }); this.l = []; this.lost = 0; this.n = 0; this.w = new Worker('probe-worker.js'); this.w.onmessage = ({ data: [k, v] }) => this.tone(k, v); this.sent = new Map(); this.k = 0; this.promise = new Promise((r, j) => { this.ok = r; this.no = j; });
    this.t = setTimeout(() => this.end('Der andere PC antwortet nicht. Die Messung braucht dort RemoteLink 1.14 und darf nicht auf „nur ansehen“ stehen.'), 4000); step('Eingabe wird gemessen …'); g.send({ op: 'probe-on' });
  }
  msg(m) {
    if (m.probeErr) { this.end(m.probeErr); return; } if (m.probe) { this.at = m.probe; clearTimeout(this.t); this.t = setTimeout(() => this.end('Das Messfenster ist im Bild nicht zu sehen. Liegt ein Vollbildspiel davor?'), 4000); return; }
    if (this.cur && m.hit === this.cur.n) { this.cur.got = m.got; this.cur.done = m.done; this.check(); }
  }
  // Farbe an einer Stelle des Messfensters, die der Mauszeiger nicht verdeckt. Auslesen dauert bei großen Bildern viele
  // Millisekunden. Hier würde es die nächsten Klicks und Bilder aufhalten und mitgemessen, darum macht es ein eigener Faden.
  look(f, w, h, t, m) {
    if (!this.at || this.over || this.white !== undefined && !this.cur || this.cur?.seen) return; const a = this.at; const k = ++this.k; const c = f.clone(); this.sent.set(k, { t, m, cur: this.cur }); this.w.postMessage([k, c, Math.floor((a.x + a.s / 4) * w / a.w), Math.floor((a.y + a.s / 4) * h / a.h)], [c]);
  }
  tone(k, v) {
    const s = this.sent.get(k); this.sent.delete(k); const white = v > 170 ? true : v < 85 ? false : null; if (this.over || white === null || s.cur !== this.cur) return;
    if (this.white === undefined) { if (white) return; this.white = false; clearTimeout(this.t); this.next(); return; } if (this.cur && !this.cur.seen && white !== this.white) { this.cur.seen = s.t; this.cur.m = s.m; this.white = white; this.check(); }
  }
  // Ungleichmäßige Pausen, damit der Klick nicht immer zur selben Stelle im Bildtakt fällt
  next() { this.t = setTimeout(() => { if (this.over) return; if (this.n >= 24) { this.end(); return; } this.step(`Eingabe wird gemessen: Klick ${this.n + 1} von 24 …`); this.cur = { n: ++this.n, t0: now() }; this.g.send({ op: 'probe', n: this.n }); this.t = setTimeout(() => { this.lost++; this.cur = null; if (this.lost > 5) this.end('Die Klicks kommen nicht im Bild an. Liegt ein Vollbildspiel davor?'); else this.next(); }, 1000); }, 70 + Math.random() * 90); }
  check() {
    const c = this.cur; if (!c?.seen || c.got === undefined || !this.g.clock) return; clearTimeout(this.t); const off = this.g.clock.off; this.l.push({ way: Math.max(0, c.got + off - c.t0), app: Math.max(0, c.done - c.got), back: Math.max(0, c.seen - c.done - off), total: c.seen - c.t0, ...this.parts(c, off) }); this.cur = null; this.next();
  }
  // Den Rückweg aufteilen. Kam die Farbe erst mit einer Wiederholung, hat unterwegs etwas ein Bild zurückgehalten
  parts(c, off) { if (!c.m) return {}; const { f, t, t2 } = c.m; if (f.still) return { rep: 1 }; const p = (x) => Math.max(0, x); return { rep: 0, show: p(f.shown - c.done), enc: f.wait + f.conv + f.enc, net: p(f.at - f.out - off) + p(t - f.at), dec: p(t2 - t), draw: p(c.seen - t2) }; }
  end(err) { if (this.over) return; this.over = true; clearTimeout(this.t); this.w.terminate(); this.g.send({ op: 'probe-off' }); if (err) this.no(new Error(err)); else this.ok(inputSummary(this.l, this.lost)); }
}
export const inputText = (s, hz) => [`Eingabe bis Bild: ${num(s.total)} ms im Mittel, selten bis ${num(s.worst)} ms (${s.n} Klicks${s.lost ? `, ${s.lost} verloren` : ''}).`, `Davon ${num(s.way)} ms bis zum anderen PC, ${num(s.app)} ms bis das Fenster dort den Klick hat und ${num(s.back)} ms, bis der Farbwechsel hier gezeichnet ist.`, ...(s.show === undefined ? [] : [`Der Rückweg im Einzelnen: ${num(s.show)} ms, bis Windows dort das neue Bild zeigt, ${num(s.enc)} ms abholen und kodieren, ${num(s.net)} ms Leitung, ${num(s.dec)} ms dekodieren, ${num(s.draw)} ms zeichnen.`]), ...(s.rep ? [`Bei ${s.rep} von ${s.n} Klicks kam die Änderung erst mit einer Wiederholung an. Ein Encoder oder Decoder hält also Bilder zurück.`] : []), `Nicht dabei: Maus und Monitor hier${hz ? ` (bei ${hz} Hz im Schnitt etwa ${num(500 / hz)} ms bis zur Anzeige)` : ''} und die Rechenzeit des Spiels.`];

// Maus einfangen: Versteckt das Spiel den Zeiger, zählen nur noch Bewegungen, nicht mehr die Stelle
class Grab {
  constructor(g) {
    this.g = g; this.hidden = false; this.held = 0; this.dx = 0; this.dy = 0; this.off = false; this.wh = new Wheel(/Mac/.test(navigator.platform)); this.c = g.rfb._canvas; const o = { capture: true }; this.un = []; const at = (t, n, f) => { t.addEventListener(n, f, o); this.un.push(() => t.removeEventListener(n, f, o)); };
    for (const n of ['pointerrawupdate', 'mousemove', 'mousedown', 'mouseup', 'wheel', 'click', 'auxclick', 'contextmenu', 'pointermove', 'pointerdown', 'pointerup']) at(window, n, (e) => this.ev(e)); at(document, 'pointerlockchange', () => this.change());
    at(this.c, 'mousedown', () => { if (this.want() && !this.locked) this.lock(); }); at(window, 'keydown', (e) => { if (e.ctrlKey && e.altKey && e.code === 'KeyM') { e.preventDefault(); e.stopImmediatePropagation(); this.toggle(); } });
  }
  get locked() { return document.pointerLockElement === this.c; }
  want() { return !this.g.dead && !this.g.rfb.viewOnly && (this.forced || (this.hidden && !this.off)); }
  remote(shown) { clearTimeout(this.t); if (shown) { this.hidden = false; this.off = false; if (!this.forced) this.free(); } else this.t = setTimeout(() => { this.hidden = true; if (document.hasFocus()) this.lock(); }, 250); }
  toggle() { if (this.locked || this.forced) { this.forced = false; this.off = true; this.free(); } else { this.forced = true; this.off = false; this.lock(); } }
  async lock() { if (!this.want() || this.locked || this.busy) return; this.busy = true; try { await this.c.requestPointerLock({ unadjustedMovement: true }).catch((e) => { if (e.name === 'NotSupportedError') return this.c.requestPointerLock(); throw e; }); } catch { /* beim nächsten Klick */ } this.busy = false; }
  free() { if (this.locked) { this.own = true; document.exitPointerLock(); } }
  // Nur am Mac: jede Bewegung einzeln, solange die Maus gefangen ist. Jede Sekunde kommt zurück, was macOS selbst gezählt hat
  each(on) { clearInterval(this.ti); const ask = () => window.api.call('mouse-each', on).then((r) => { if (r && this.locked && r.mac > (this.mac?.mac || 0) * 0.9) this.mac = r; }).catch(() => {}); ask(); if (on) this.ti = setInterval(ask, 1000); }
  change() {
    this.each(this.locked);
    if (this.locked) { this.own = false; if (!this.told) { this.told = true; toast('Maus gefangen. Freigeben: Strg+Alt+M', 3500); } return; } if (this.held) { this.held = 0; this.push(0, 0); }
    // Esc löst im Browser die Maus; das Spiel soll die Taste trotzdem bekommen und die Maus behalten
    if (!this.own && document.hasFocus() && this.want()) { this.g.key('Escape'); this.re = setTimeout(() => this.lock(), 1300); } this.own = false;
  }
  // mousemove kommt nur einmal je Bild hier. Das Spiel dort zeichnet öfter, manche seiner Bilder gingen leer aus, und Drehen ruckelt.
  // pointerrawupdate kommt so oft, wie die Maus meldet. Mehr als 500 je Sekunde bringen nichts und kosten hier nur Zeit.
  move(now_) {
    const t = performance.now(); if (!now_ && t - (this.sent || 0) < 1.9) { this.mt ||= setTimeout(() => { this.mt = 0; this.move(true); }, 2); return; } clearTimeout(this.mt); this.mt = 0;
    const x = Math.trunc(this.dx); const y = Math.trunc(this.dy); if (!x && !y) return; this.dx -= x; this.dy -= y; this.sent = t; this.push(x, y);
    if (t - (this.t0 || 0) > 1000) { this.rate = Math.max(this.cnt || 0, (this.rate || 0) * 0.9); this.t0 = t; this.cnt = 0; } this.cnt++;
  }
  push(x, y, wx = 0, wy = 0) { const b = new DataView(new ArrayBuffer(11)); b.setUint8(0, 1); b.setInt16(1, this.held); [x, y, wx, wy].forEach((v, i) => b.setInt16(3 + 2 * i, Math.max(-32768, Math.min(32767, Math.round(v))))); this.g.send(new Uint8Array(b.buffer)); }
  ev(e) {
    if (!this.locked) return; e.preventDefault(); e.stopImmediatePropagation(); if (e.type === 'pointerrawupdate') this.raw = true; if (e.type === 'pointerrawupdate' || (e.type === 'mousemove' && !this.raw)) { this.dx += e.movementX; this.dy += e.movementY; this.move(); } else if (e.type === 'mousedown' || e.type === 'mouseup') { const b = [1, 2, 4, 128, 256][e.button] || 0; this.move(true); if (e.type === 'mousedown') this.held |= b; else this.held &= ~b; this.push(0, 0); } else if (e.type === 'wheel') { const [x, y] = this.wh.add(e.deltaX, e.deltaY, e.deltaMode); if (x || y) this.push(0, 0, x, y); }
  }
  stop() { clearInterval(this.ti); if (this.locked) this.each(false); clearTimeout(this.t); clearTimeout(this.re); clearTimeout(this.mt); this.forced = false; this.free(); for (const u of this.un) u(); }
}

// ---- Messwerte einblenden ----
const title = (i) => `${i.w}×${i.h} · ${CODEC[i.codec]}`;
export function text(g, set = '') {
  const i = g.info; const s = summary(g.frames); const c = g.live(); return [`RemoteLink Spielemodus: ${title(i)}, höchstens ${i.fps} Bilder/s (Monitor ${i.hz} Hz), ${num(i.kbit / 1000, 0)} Mbit/s ${i.codec >= 4 ? 'höchstens nötig' : c.top && c.kbit < c.top * 0.9 ? `gerade erlaubt, ${num(c.top / 1000, 0)} eingestellt` : 'eingestellt'}`, ...(set ? [`Einstellung: ${set}`] : []), ...(g.input ? inputText(g.input) : []), `Encoder: ${i.name}; ${i.gpu ? 'bleibt auf der Grafikkarte' : `über den Prozessor (${i.why || 'kein Hardware-Encoder'})`}`,
    `Hier: ${c.fps} Bilder/s, ${num((c.bytes || 0) * 8 / 1e6)} Mbit/s, dort gezeichnet ${c.composed ?? '?'}, ausgelassen ${c.skips ?? 0}${c.lag ? `, Encoder hält ${c.lag} zurück` : ''}`, `Laufzeit hin und zurück: ${num(g.clock?.rtt || 0)} ms`, ...(g.mouse.rate ? [`Gefangene Maus: bis ${num(g.mouse.rate, 0)} Bewegungen/s${g.mouse.mac ? ` (macOS zählt ${g.mouse.mac.mac}, in der App kommen ${g.mouse.mac.app} an)` : ''}`] : []), ...PARTS.map(([k, t]) => `${t}: ${num(s[k])} ms`), `Zusammen: ${num(s.total)} ms (selten bis ${num(s.worst)} ms)`, ...[hitchText(hitches(g.flow, i.fps)), beatText(g.beat, i.fps)].filter(Boolean), ...verdict(s, i, c), ...(c.front ? [`Dort im Vordergrund: ${c.front}`] : [])].join('\n');
}
export function panel(get, { copy, analyse, close, measure, set = () => '' }) {
  const box = el('div', { id: 'gstat' }); let b = null; const row = (t) => { const v = el('b'); const f = el('i'); return { r: el('div', { class: 'gr' }, el('span', {}, t), el('div', { class: 'gb' }, f), v), v, f }; };
  const draw = () => {
    const g = get(); if (!g || !g.info || !g.frames.length) { b = null; box.replaceChildren(el('div', { class: 'dim' }, g ? 'Warte auf bewegte Bilder …' : 'Messwerte gibt es nur im Spielemodus.'), g && el('div', { class: 'dim' }, g.state()), el('div', { class: 'row' }, g && el('button', { class: 'flat', onclick: () => copy(`RemoteLink Spielemodus: ${get()?.state()}`) }, 'Kopieren'), el('button', { class: 'flat', onclick: close }, 'Schließen'))); return; }
    if (!b) { b = { h: el('b'), sub: el('div', { class: 'dim' }), rows: PARTS.map(([, t]) => row(t)), sum: el('div', { class: 'gsum' }), inp: el('div'), say: el('div') }; box.replaceChildren(b.h, b.sub, ...b.rows.map((x) => x.r), b.sum, b.inp, b.say, el('div', { class: 'row wrap' }, el('button', { class: 'flat', onclick: measure }, 'Eingabe messen'), el('button', { class: 'flat', onclick: () => copy(text(get(), set())) }, 'Kopieren'), el('button', { class: 'flat', onclick: analyse }, 'Analyse …'), el('button', { class: 'flat', onclick: close }, 'Schließen'))); }
    const s = summary(g.frames); const c = g.live(); const i = g.info; b.h.textContent = `${c.fps} Bilder/s · ${num((c.bytes || 0) * 8 / 1e6)} Mbit/s`; b.sub.textContent = `${title(i)} · ${i.gpu ? 'auf der Grafikkarte' : i.hw ? 'Hardware' : 'Prozessor'} · Netz ${num(g.clock?.rtt || 0)} ms`; const top = Math.max(4, ...PARTS.map(([k]) => s[k]));
    PARTS.forEach(([k], n) => { b.rows[n].v.textContent = num(s[k]); b.rows[n].f.style.width = `${s[k] / top * 100}%`; }); b.sum.textContent = `Zusammen ${num(s.total)} ms, selten bis ${num(s.worst)} ms. Dazu kommen Monitor und Maus hier.`; if (b.in !== g.input) { b.in = g.input; b.inp.replaceChildren(...(g.input ? inputText(g.input).slice(0, -1).map((t) => el('p', {}, t)) : [])); } const say = [hitchText(hitches(g.flow, i.fps)), beatText(g.beat, i.fps), ...verdict(s, i, c)].filter(Boolean); if (b.said !== say.join()) { b.said = say.join(); b.say.replaceChildren(...say.map((t) => el('p', {}, t))); }
  };
  draw(); const t = setInterval(draw, 1000); box.stop = () => { clearInterval(t); box.remove(); }; return box;
}

// ---- Analyse: Höchstwerte von Leitung, Encoder und Decoder ----
const hzHere = () => new Promise((r) => { const l = []; const f = (t) => { l.push(t); if (l.length < 40) requestAnimationFrame(f); else r(Math.round(1000 / ((l[39] - l[9]) / 30))); }; requestAnimationFrame(f); });
// Spielt die Bilder des Encoders so schnell wie möglich ab
async function decodeMax(clip) {
  let n = 0; let err = null; const d = new Decoder((e) => { err = e; }); const first = clip.findIndex((f) => f.key); if (first < 0) return 0; const l = clip.slice(first); let t = 0; const run = (f, k) => { const p = d.decode(f.data, f.codec, f.key, k === 0, f.w, f.h); return p && p.promise.then(() => { if (p.frame) { n++; p.frame.close(); } }); };
  await run(l[0], 0); t = performance.now(); n = 0; const open = []; for (let k = 1; k < l.length && !err; k++) { open.push(run(l[k], k)); if (open.length >= 4) await open.shift(); } await Promise.all(open); const s = (performance.now() - t) / 1000; d.close(); return err || n < l.length / 2 ? 0 : n / s;
}
const name = (c) => `${c.w}×${c.h} ${CODEC[c.codec]}${c.kbit ? ` mit ${speed(c.kbit / 1000)}` : ''}${c.codec < 4 && c.cpu && c.full && !c.kbit ? ' über den Prozessor' : ''}`;
export class Bench {
  constructor({ wish, open, close, send, step, done, links }) { Object.assign(this, { close, step, done }); this.id = `b${crypto.randomUUID()}`; this.send = (o) => send(this.id, enc.encode(JSON.stringify(o))); this.r = { cases: [], video: 'VideoDecoder' in window, links: { ...links } }; this.q = Promise.resolve(); hzHere().then(async (h) => { this.r.here = h; await sync(); open(this.id, wish); }); step('Verbindung wird gemessen …'); }
  event(ev, d) { if (ev === 'data') this.q = this.q.then(() => this.data(d)).catch((e) => this.end(e.message)); else if (ev === 'fail') this.end(d.message); else if (ev === 'net') Object.assign(this.r, d); else if (ev === 'close') this.q = this.q.then(() => this.end(this.ok ? '' : 'Die Verbindung ist abgerissen.')); }
  async data(d) {
    if (this.over) return; if (d[8] === 1) { const f = head(d); if (f.codec >= 4) { this.raw(f); return; } f.data = f.data.slice(); this.clip.push(f); if (this.clip.length === this.need) await this.play(); return; }
    const m = json(d); if (m.step) { this.r.hz = m.hz; this.r.monH = m.h; } else if (m.net) { this.r.crypt = m.crypt; if (m.link) this.r.links.there = m.link; this.step('Encoder und Decoder werden gemessen …'); this.send({}); } else if (m.enc) { this.cur = m.enc; this.clip = []; this.need = m.frames; this.step(`Art ${this.r.cases.length + 1}: ${name(m.enc)} …`); if (!m.frames) await this.play(); } else if (m.raw) { this.cur = m.raw; this.rs = { n: 0, show: 0, t: now(), bytes: 0 }; this.step(`Art ${this.r.cases.length + 1}: ${name(m.raw)} …`); } else if (m.rawEnd !== undefined) { const s = this.rs; const sec = (s.last - s.t) / 1000; const dec = s.err || !s.n ? 0 : s.n / sec; this.r.cases.push({ ...this.cur, err: s.err, ms: m.ms, fps: dec, dec, show: s.show / Math.max(1, s.n), bytes: s.bytes }); this.send({}); } else if (m.done) { this.ok = true; this.end(''); }
  }
  raw(f) { const s = this.rs; try { const v = picture(f); this.cx ||= document.createElement('canvas').getContext('2d', { alpha: false, desynchronized: true }); const c = this.cx.canvas; if (c.width !== f.w || c.height !== f.h) { c.width = f.w; c.height = f.h; } this.cx.drawImage(v, 0, 0); v.close(); s.n++; s.last = now(); s.show += s.last - f.at; s.bytes = f.data.length; } catch (e) { s.err = e.message; } this.send({}); }
  async play() { const dec = this.need ? await decodeMax(this.clip) : 0; this.r.cases.push({ ...this.cur, dec, full: this.cur.full ?? this.cur.h === this.r.monH }); this.send({}); }
  end(err) { if (this.over) return; this.over = true; this.close(this.id); this.done(err, this.r); }
  stop() { this.over = true; this.close(this.id); }
}
export function report(r, hz) {
  const q = { ...r, hz }; const best = advice(q); const all = rate(q); const g = r.mbit / 1000; const nic = (n) => (n ? speed(n) : 'unbekannt');
  const L = [['Leitung samt Verschlüsselung', g >= 1 ? `${num(g)} Gbit/s` : `${num(r.mbit, 0)} Mbit/s`], ['Netzwerkkarte hier und dort', `${nic(r.links?.here)}, ${nic(r.links?.there)}`], ['Laufzeit hin und zurück', `${num(r.rtt)} ms`], ['Verschlüsselung allein', `${num(r.crypt)} GB/s, also ${num(0.1 / r.crypt, 3)} ms für ein Bild mit 100 kB`], ['Monitor dort', r.hz ? `${r.hz} Hz` : '?'], ['Monitor hier', `${r.here} Hz`]];
  const same = (c) => best && c.codec === best.codec && c.w === best.w && c.h === best.h && (c.kbit || 0) === (best.kbit || 0) && !!c.cpu === !!best.cpu;
  const T = all.map((c) => [`${same(c) ? '★ ' : ''}${name(c)}`, c.err ? 'geht nicht' : c.codec >= 4 ? `nur Umrechnen (${num(c.ms)} ms)` : `${num(c.fps, 0)} Bilder/s (${num(c.ms)} ms)`, c.dec ? `${num(c.dec, 0)} Bilder/s` : 'geht nicht', c.lat ? `${num(c.lat)} ms` : '', c.need ? speed(c.need) : '', `${c.bad || (c.can >= (hz || 60) ? 'gut' : `bis ${c.can} Bilder/s`)}${c.lag ? `, hält ${c.lag} ${c.lag === 1 ? 'Bild' : 'Bilder'} zurück` : ''}`, [c.name, c.err].filter(Boolean).join(': ')]);
  const say = []; if (best) { const fps = Math.min(best.can, hz || best.can); say.push(`Am besten: ${name(best)}, bis etwa ${fps} Bilder/s, ungefähr ${num(best.lat)} ms je Bild.`); if (best.can < (hz || 60)) say.push(best.codec >= 4 ? 'Die Grenze sind Leitung und Weiterreichen der großen Bilder.' : best.fps < best.dec ? 'Die Grenze ist der Encoder des anderen PCs.' : 'Die Grenze ist der Decoder dieses Geräts.'); } else say.push('Keine Art hat auf diesem Gerät funktioniert.');
  const raw = all.find((c) => c.codec === 4 && c.full && !c.err); if (raw && hz) { const w = tight(raw.w * raw.h * 32 * hz * 1.03 / 1e6, r.links); if (w) say.push(`Unkomprimiert in voller Auflösung mit ${hz} Bildern/s: ${w}`); } if (r.hz && r.here && r.here < r.hz * 0.9) say.push(`Der Monitor hier läuft nur mit ${r.here} Hz, der andere mit ${r.hz} Hz. Übertragen wird, was hier zu sehen ist. Mehr Hz hier bedeuten ein flüssigeres Bild und weniger Verzögerung.`); if (r.mbit < 60) say.push('Die Leitung ist knapp. Eine kleinere Auflösung oder Datenrate hilft.');
  return { lines: L, table: T, say, best, text: ['RemoteLink Analyse', ...L.map((x) => x.join(': ')), ...T.map((x) => `${x[0]}: Kodieren ${x[1]}, hier ${x[2]}, Verzögerung ${x[3] || '–'}, Bedarf ${x[4] || '–'}; ${x[5]}; ${x[6]}`), ...say].join('\n') };
}
