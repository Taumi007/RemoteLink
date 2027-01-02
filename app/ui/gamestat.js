// Auswertung der Messwerte des Spielemodus: wo bleibt die Zeit, was bremst?
export const PARTS = [['wait', 'Bild abholen'], ['conv', 'Umrechnen'], ['enc', 'Kodieren'], ['net', 'Verschlüsselung und Leitung'], ['ipc', 'In der App weiterreichen'], ['dec', 'Dekodieren'], ['draw', 'Zeichnen']];
const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);
export const quant = (l, q) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : 0; };
export function summary(frames) {
  const o = {}; for (const [k] of PARTS) o[k] = mean(frames.map((f) => f[k])); const t = frames.map((f) => PARTS.reduce((a, [k]) => a + f[k], 0));
  o.total = mean(t); o.worst = quant(t, 0.99); o.netMid = quant(frames.map((f) => f.net), 0.5); o.netBad = quant(frames.map((f) => f.net), 0.97); return o;
}
export const CODEC = { 1: 'H.264', 2: 'H.265', 4: 'Unkomprimiert', 8: 'Unkomprimiert, halbe Farben' }; export const VIDEO = { 1: 'h264', 2: 'h265', 4: 'raw', 8: 'raw12' };
export const speed = (m) => (m >= 1000 ? `${(m / 1000).toLocaleString('de-AT', { maximumFractionDigits: 1 })} Gbit/s` : `${Math.round(m)} Mbit/s`);
// Mbit/s für unkomprimierte Bilder: 4 = vier Byte je Bildpunkt, 8 = eineinhalb
export const rawNeed = (codec, w, h, fps) => w * h * (codec === 4 ? 4 : 1.5) * 8 * fps * 1.03 / 1e6;
// Warnung, wenn die Datenrate der langsameren Netzwerkkarte zu nahe kommt; sonst ''
export function tight(need, { here = 0, there = 0 } = {}) {
  const l = [here, there].filter((x) => x > 0); if (!l.length || !need) return ''; const link = Math.min(...l); if (need <= link * 0.8) return ''; const who = here === there ? 'Die Netzwerkkarten schaffen' : link === there ? 'Die Netzwerkkarte des anderen PCs schafft' : 'Die Netzwerkkarte hier schafft';
  return `Achtung: ${who} nur ${speed(link)}. ${need > link * 0.95 ? 'Das reicht nicht, es werden Bilder ausfallen.' : 'Das ist zu knapp, andere Übertragungen würden stören.'} Weniger Bilder, kleinere Auflösung oder ein Codec helfen.`;
}
// Takt des Bildschirms hier. raf: er zeigt ein neues Bild (was vorher gezeichnet wurde, ist drauf). paint: ein Bild ist fertig,
// made: wann es dort entstand (Uhr dort). Daraus folgt, wann der andere PC das nächste holen soll, damit es knapp vorher fertig ist.
export class Beat {
  constructor() { this.r = []; this.d = []; this.n = 0; this.last = 0; this.slots = []; this.sent = 0; this.spare = 2; this.calm = 0; this.from = 0; }
  paint(t, made) { this.n++; this.last = t; this.d.push(t - made); if (this.d.length > 150) this.d.shift(); }
  raf(t) {
    const p = this.r[this.r.length - 1]; if (p !== undefined && t - p > 500) this.r = []; this.r.push(t); if (this.r.length > 300) this.r.shift(); const k = this.period();
    if (k && p !== undefined && t - p < k * 1.5 && this.last && t - this.last < k * 2.5) { this.slots.push({ t, n: this.n }); while (this.slots[0].t < t - 20000) this.slots.shift(); } this.n = 0;
  }
  period() { const l = this.r; if (l.length < 40) return 0; if (this.pk && l.length === 300 && l[299] - this.pt < 1000) return this.pk; const d = l.slice(1).map((x, i) => x - l[i]); const g = quant(d, 0.5); const n = d.reduce((a, x) => a + Math.round(x / g), 0); /* einzeln zählen: Die Zeiten sind gerundet, über 300 Bilder wäre es sonst eines daneben */ this.pt = l[l.length - 1]; this.pk = (this.pt - l[0]) / n; return this.pk; }
  // Vorsprung in ms: Kommen Bilder trotzdem zu spät, etwas mehr, läuft es lange glatt, wieder weniger. Mehr kostet Verzögerung, darum höchstens 7
  tune(t) {
    if (t - this.from < 3000) return; const l = this.slots.filter((x) => x.t > this.from); this.from = t; if (l.length < 60) return; const late = l.filter((x, i) => !x.n && i + 1 < l.length && l[i + 1].n > 1).length;
    if (late) { this.calm = 0; this.spare = Math.min(7, this.spare + (late > 2 ? 1.5 : 0.75)); } else if (++this.calm >= 20) { this.calm = 0; this.spare = Math.max(2, this.spare - 0.5); }
  }
  // at gilt in der Uhr dort, denn d enthält schon den Abstand der Uhren. Nur wenn beide Bildraten zusammenpassen
  order(fps, t) {
    const k = this.period(); if (!k || this.d.length < 30 || t - this.sent < 1000 || Math.abs(k - 1000 / fps) > k * 0.03) return null; this.sent = t; this.tune(t); return { period: k, at: this.r[this.r.length - 1] + 20 * k - this.spare - quant(this.d, 0.95) };
  }
  // In den letzten 20 s: so oft blieb das alte Bild stehen, so oft kam eines nie auf den Schirm
  judder() { const l = this.slots; return { sec: l.length > 1 ? (l[l.length - 1].t - l[0].t) / 1000 : 0, twice: l.filter((x) => !x.n).length, lost: l.reduce((a, x) => a + Math.max(0, x.n - 1), 0), all: l.length }; }
}
export const beatText = (b, fps) => { const k = b.period(); const j = b.judder(); if (!k || j.sec < 3) return ''; if (Math.abs(k - 1000 / fps) > k * 0.03) return `Bildschirm hier ${Math.round(1000 / k)} Hz, Bilder ${fps}/s: Das geht nicht auf, Bewegungen sind nie ganz gleichmäßig.`; return `Anzeige hier in den letzten ${Math.round(j.sec)} s: ${j.twice} Bilder doppelt, ${j.lost} nie gezeigt (von ${j.all}), Vorsprung ${b.spare.toLocaleString('de-AT', { maximumFractionDigits: 1 })} ms.`; };
// Gezeichnet wird dort hz-mal, geschickt fps-mal je Sekunde. Geht das nicht glatt auf, sind die Schritte ungleich lang.
export const uneven = (hz, fps) => { if (!(hz > fps) || !fps) return ''; const q = hz / fps; if (q > 3.5 || Math.abs(q - Math.round(q)) < 0.03) return ''; return `Der Monitor dort läuft mit ${hz} Hz, das ist kein Vielfaches von ${fps}. Bewegungen sind dadurch leicht ungleichmäßig. Besser sind ${fps * 2} Hz; der virtuelle Monitor macht das von selbst.`; };
// Kommt der Decoder hier nicht nach? Bei hoher Datenrate hat er mit jedem Bild mehr zu tun, dann hilft nur weniger davon.
// add() sagt, was der Server tun soll: 'slow' senken, 'unslow' zurück, weil es nichts gebracht hat, sonst ''.
export class Load {
  constructor() { this.l = []; this.cuts = 0; this.from = 0; this.calm = 0; this.hush = 0; this.off = false; }
  add(ms, fps, held, t) {
    if (this.off || t < this.hush) return ''; this.l.push(ms); if (this.l.length < 15) return ''; const mid = quant(this.l, 0.5); this.l = []; this.calm ||= t;
    if (mid <= Math.max(22, (1.4 + held) * 1000 / fps)) { if (t - this.calm > 5000) this.cuts = 0; return ''; } this.calm = t; this.hush = t + 1200; // erst wirken lassen
    if (!this.cuts) this.from = mid; if (this.cuts >= 4 && mid > this.from * 0.8) { this.off = true; return 'unslow'; } this.cuts++; return 'slow';
  }
}
// s: Mittelwerte, i: Angaben des Servers, c: { composed, sent, skips, fps } je Sekunde. Liefert Sätze, wichtigster zuerst.
export function verdict(s, i, c) {
  const out = []; const warn = tight(i.need, i.links); if (warn) out.push(warn); const raw = i.codec >= 4; const frame = 1000 / i.fps; const ms = (x) => `${x.toLocaleString('de-AT', { maximumFractionDigits: 1 })} ms`;
  if (!i.hw) out.push('Dort kodiert der Prozessor, nicht die Grafikkarte. Das ist die größte Bremse.'); else if (!i.gpu && !raw) out.push('Das Bild läuft dort über den Prozessor statt nur über die Grafikkarte. Das kostet Zeit.');
  if (s.dec > frame * 0.95) out.push(`Dieses Gerät dekodiert zu langsam (${ms(s.dec)} je Bild). Kleinere Datenrate oder Auflösung, weniger Bilder oder den anderen Codec probieren.`);
  else if (s.conv + s.enc > frame * 0.95) out.push(`${raw ? 'Das Umrechnen' : 'Der Encoder'} dort ist am Anschlag (${ms(s.conv + s.enc)} je Bild). Kleinere Auflösung oder weniger Bilder pro Sekunde probieren.`);
  else if (c.skips > i.fps * 0.1) out.push('Es stauen sich Bilder auf dem Weg hierher. Kleinere Datenrate oder Kabel statt WLAN probieren.');
  else if (c.composed >= 0 && c.composed < i.fps * 0.85 && c.composed > 5) out.push(`Der PC dort zeichnet selbst nur ${c.composed} Bilder/s. Die Übertragung hält mit, mehr müsste vom Spiel oder vom Monitor kommen (${i.hz} Hz).`);
  if (!raw && c.top && c.kbit < c.top * 0.9) out.push(`Die Datenrate ist von ${speed(c.top / 1000)} auf ${speed(c.kbit / 1000)} gesenkt, weil sonst Bilder warten müssten.`);
  const un = uneven(i.hz, i.fps); if (un) out.push(un);
  if (s.netBad > s.netMid + 15) out.push('Die Leitung stockt immer wieder kurz. Das ist typisch für WLAN.');
  if (!out.length) { const [k, t] = PARTS.reduce((a, b) => (s[b[0]] > s[a[0]] ? b : a)); out.push(s[k] < 2 ? 'Alles im grünen Bereich, kein Engpass.' : `Kein Engpass. Am meisten Zeit braucht „${t}“ (${ms(s[k])}).`); } return out;
}
// Alle gemessenen Arten bewerten. can: so viele Bilder/s gehen dauerhaft, lat: geschätzte ms je Bild, need: Mbit/s, bad: warum nicht
export function rate(r) {
  const hz = r.hz || 60; const cap = Math.min(...[r.mbit, r.links?.here, r.links?.there].filter((x) => x > 0)); const gpu = new Set(r.cases.filter((c) => c.gpu && !c.err).map((c) => c.codec));
  return r.cases.map((c) => {
    const o = { ...c, can: 0, lat: 0, need: 0, bad: '' }; if (c.err) { o.bad = 'geht dort nicht'; return o; } if (!(c.dec > 0)) { o.bad = 'geht hier nicht'; return o; }
    const raw = c.codec >= 4; o.can = Math.floor(Math.min(c.fps || c.dec, c.dec) * 0.85); const fps = Math.min(o.can, hz); const line = (c.bytes || 0) * 8 / 1000 / (r.mbit || 1000); o.lat = c.ms + line + (raw ? (c.show || 0) + c.w * c.h * 4 / 8e6 : 1000 / c.dec); // unkomprimiert muss das Bild erst von der Grafikkarte geholt werden, mit etwa 8 GB/s
    o.need = raw ? rawNeed(c.codec, c.w, c.h, fps) : c.kbit ? c.kbit / 1000 : (c.bytes || 0) * 8 * fps / 1e6;
    if (o.need > cap * 0.8) o.bad = 'zu viel für die Leitung'; else if (!c.gpu && !raw && gpu.has(c.codec)) o.bad = 'nur zum Vergleich'; return o;
  });
}
// Beste Einstellung: zuerst volle Auflösung und Bildrate, dann wenig Verzögerung, dann mehr Datenrate.
// Über 300 Mbit/s ist nichts mehr zu sehen, ein Spiel füllt sie aber aus, anders als das Messbild, und dann kommt der Decoder nicht nach.
export function advice(r) {
  const hz = r.hz || 60; const l = rate(r).filter((c) => !c.bad); if (!l.length) return null; const score = (c) => Math.min(c.can, hz) * Math.sqrt(c.w * c.h); const top = Math.max(...l.map(score)); const good = l.filter((c) => score(c) >= top * 0.97);
  const base = good.filter((c) => !c.kbit); const low = (l) => l.reduce((a, b) => (b.lat < a.lat ? b : a)); let best = low(base.length ? base : good);
  // H.265 zeigt bei gleicher Datenmenge mehr. Das ist 1,5 ms wert, weniger als ein Achtel Bild
  const hevc = best.codec === 1 && (base.length ? base : good).filter((c) => c.codec === 2 && c.lat <= best.lat + 1.5); if (hevc?.length) best = low(hevc); if (best.codec >= 4) return best;
  return good.filter((c) => c.codec === best.codec && c.h === best.h && c.kbit && c.kbit <= 300000 && c.kbit / 1000 <= r.mbit * 0.5 && c.lat <= best.lat + 1).reduce((a, b) => (b.kbit > (a.kbit || 0) ? b : a), best);
}
// Die Einstellung als Werte für das Bildprofil
export function setting(b, hz) { const fps = [240, 165, 144, 120, 90, 75, 60, 30].find((x) => x <= b.can) || 30; return { mode: 'game', video: VIDEO[b.codec], height: b.full ? 0 : b.h, fps: hz && b.can >= hz ? 0 : fps, kbit: b.codec < 4 && b.kbit || 0 }; }
// Ruckler: Bilder, nach denen hier zu lange nichts kam, und wo die Lücke entstand.
// l: je Bild { shown, out (Uhr dort), at, paint (Uhr hier), still } in ms
export const CAUSE = { there: 'schon im Spiel oder in Windows dort', enc: 'beim Abholen und Kodieren', net: 'auf dem Weg hierher', here: 'beim Dekodieren und Zeichnen hier' };
export function hitches(l, fps) {
  const big = 1600 / fps; const o = { n: 0, there: 0, enc: 0, net: 0, here: 0, sec: l.length > 1 ? (l[l.length - 1].paint - l[0].paint) / 1000 : 0, every: 0 }; const at = [];
  for (let i = 1; i < l.length; i++) {
    const a = l[i - 1]; const b = l[i]; if (a.still || b.still || b.paint - a.paint <= big) continue; const k = b.shown - a.shown > big ? 'there' : b.out - a.out > big ? 'enc' : b.at - a.at > big ? 'net' : 'here'; o[k]++; o.n++; at.push(b.paint);
  }
  if (at.length > 1) o.every = (at[at.length - 1] - at[0]) / (at.length - 1) / 1000; return o;
}
export function hitchText(o) {
  if (o.sec < 3) return ''; const s = (x) => x.toLocaleString('de-AT', { maximumFractionDigits: 1 }); if (!o.n) return `Ruckler in den letzten ${Math.round(o.sec)} s: keine.`;
  return `Ruckler in den letzten ${Math.round(o.sec)} s: ${o.n}${o.every ? `, im Schnitt alle ${s(o.every)} s` : ''}. Entstanden: ${Object.entries(CAUSE).filter(([k]) => o[k]).map(([k, t]) => `${o[k]} ${t}`).join(', ')}.`;
}
// Eingabe bis Bild. l: je Klick { way, app, back, total } in ms
export function inputSummary(l, lost = 0) {
  const o = { n: l.length, lost }; for (const k of ['way', 'app', 'back', 'total']) o[k] = mean(l.map((x) => x[k])); o.rep = l.filter((x) => x.rep).length; const q = l.filter((x) => x.rep === 0); if (q.length) for (const k of ['show', 'enc', 'net', 'dec', 'draw']) o[k] = mean(q.map((x) => x[k])); o.mid = quant(l.map((x) => x.total), 0.5); o.worst = quant(l.map((x) => x.total), 0.95); return o;
}
