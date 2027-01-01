// Auswertung der Messwerte des Spielemodus: wo bleibt die Zeit, was bremst?
export const PARTS = [['wait', 'Bild abholen'], ['conv', 'Umrechnen'], ['enc', 'Kodieren'], ['net', 'Verschlüsselung und Leitung'], ['ipc', 'In der App weiterreichen'], ['dec', 'Dekodieren'], ['draw', 'Zeichnen']];
const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);
export const quant = (l, q) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : 0; };
export function summary(frames) {
  const o = {}; for (const [k] of PARTS) o[k] = mean(frames.map((f) => f[k])); const t = frames.map((f) => PARTS.reduce((a, [k]) => a + f[k], 0));
  o.total = mean(t); o.worst = quant(t, 0.99); o.netMid = quant(frames.map((f) => f.net), 0.5); o.netBad = quant(frames.map((f) => f.net), 0.97); return o;
}
// s: Mittelwerte, i: Angaben des Servers, c: { composed, sent, skips, fps } je Sekunde. Liefert Sätze, wichtigster zuerst.
export function verdict(s, i, c) {
  const out = []; const frame = 1000 / i.fps; const ms = (x) => `${x.toLocaleString('de-AT', { maximumFractionDigits: 1 })} ms`;
  if (!i.hw) out.push('Dort kodiert der Prozessor, nicht die Grafikkarte. Das ist die größte Bremse.'); else if (!i.gpu) out.push('Das Bild läuft dort über den Prozessor statt nur über die Grafikkarte. Das kostet Zeit.');
  if (s.dec > frame * 0.95) out.push(`Dieses Gerät dekodiert zu langsam (${ms(s.dec)} je Bild). Kleinere Auflösung, weniger Bilder oder den anderen Codec probieren.`);
  else if (s.conv + s.enc > frame * 0.95) out.push(`Der Encoder dort ist am Anschlag (${ms(s.conv + s.enc)} je Bild). Kleinere Auflösung oder weniger Bilder pro Sekunde probieren.`);
  else if (c.skips > i.fps * 0.1) out.push('Es stauen sich Bilder auf dem Weg hierher. Kleinere Datenrate oder Kabel statt WLAN probieren.');
  else if (c.composed >= 0 && c.composed < i.fps * 0.85 && c.composed > 5) out.push(`Der PC dort zeichnet selbst nur ${c.composed} Bilder/s. Die Übertragung hält mit, mehr müsste vom Spiel oder vom Monitor kommen (${i.hz} Hz).`);
  if (s.netBad > s.netMid + 15) out.push('Die Leitung stockt immer wieder kurz. Das ist typisch für WLAN.');
  if (!out.length) { const [k, t] = PARTS.reduce((a, b) => (s[b[0]] > s[a[0]] ? b : a)); out.push(s[k] < 2 ? 'Alles im grünen Bereich, kein Engpass.' : `Kein Engpass. Am meisten Zeit braucht „${t}“ (${ms(s[k])}).`); } return out;
}
// Was die Analyse hergibt: höchste Bildrate je Auflösung und Codec
export function advice(r) {
  const l = r.cases.filter((c) => !c.err && c.dec > 0).map((c) => ({ ...c, can: Math.floor(Math.min(c.fps, c.dec) * 0.85) })); if (!l.length) return null;
  const score = (c) => Math.min(c.can, r.hz || 60) * Math.sqrt(c.w * c.h) * (c.codec === 2 ? 1.1 : 1); return l.reduce((a, b) => (score(b) > score(a) ? b : a));
}
