// Bildprofile in der Oberfläche: Auswahl, Formular, Beschreibung. Gespeichert wird im Hauptprozess.
import { el } from './dom.js'; import { rawNeed, tight, speed } from './gamestat.js';
// Was diese Einstellung an Leitung braucht, mit Warnung, wenn es knapp wird
function loadText(p, at) {
  const raw = /^raw/.test(p.video); if (!raw && !(p.kbit >= 100000)) return ''; const size = at?.w ? at : { w: 2560, h: 1440, hz: 60 }; const h = p.height && p.height < size.h ? p.height : size.h; const need = raw ? rawNeed(p.video === 'raw' ? 4 : 8, size.w * h / size.h, h, p.fps || size.hz || 60) : p.kbit / 1000;
  const warn = at && tight(need, at); const ex = at?.w ? '' : ` (Beispiel: ${Math.round(size.w * h / size.h)}×${h} mit ${p.fps || 60} Bildern/s)`; return `Braucht bis zu ${speed(need)}${ex}. ${warn || (at?.here && at?.there ? 'Das passt zu den Netzwerkkarten.' : 'Die Geschwindigkeit der Netzwerkkarten ist nicht ganz bekannt; die Analyse misst die Leitung.')}`;
}
export const resolve = (list, std, conn) => { const p = list.find((x) => x.id === conn.profile) || list.find((x) => x.id === std) || list[0]; return { ...p, ...conn.tune }; };
// Für Berichte: Profil, was daran für diesen PC geändert ist, und was sich daraus ergibt
export const current = (list, std, conn) => { const p = list.find((x) => x.id === conn.profile) || list.find((x) => x.id === std) || list[0]; const v = resolve(list, std, conn); return `Profil „${p.name}“${conn.tune ? ', für diesen PC angepasst' : ''}: ${describe(v)}${v.mode === 'game' && !v.kbit && !/^raw/.test(v.video) ? ', Datenrate automatisch' : ''}`; };
const num = (n) => n.toLocaleString('de-AT');
export function describe(p) { return p.fit ? `${base(p)}, Auflösung wie mein Bildschirm` : base(p); }
function base(p) {
  const q = p.quality >= 9 ? 'beste Bildqualität' : p.quality <= 3 ? 'wenig Daten' : 'ausgewogene Bildqualität'; const c = { h264: 'H.264', h265: 'H.265', off: 'ohne Video', raw: 'unkomprimiert', raw12: 'unkomprimiert mit halber Farbauflösung' }[p.video];
  return p.mode === 'game' ? ['Spielemodus', p.height ? `bis ${p.height}p` : 'volle Auflösung', p.fps ? `${p.fps} Bilder/s` : 'so viele Bilder wie der Monitor hier', /^raw/.test(p.video) ? '' : p.kbit ? `${num(p.kbit / 1000)} Mbit/s` : q, c !== 'ohne Video' && c].filter(Boolean).join(', ') : ['Arbeiten', q, c].filter(Boolean).join(', ');
}
const sel = (v, o) => { const s = el('select', {}, ...o.map(([k, t]) => el('option', { value: String(k) }, t))); if (!o.some(([k]) => String(k) === String(v))) s.append(el('option', { value: String(v) }, num(Number(v)))); s.value = String(v); return s; };
const field = (t, i, h) => el('label', { class: 'f' }, el('span', {}, t), i, h && el('small', { class: 'dim' }, h));
// Liefert { node, get }; change wird bei jeder Änderung gerufen
// at: { w, h, hz } des anderen Monitors und { here, there } der Netzwerkkarten, falls bekannt
export function form(p, change = () => {}, at = null) {
  const mode = sel(p.mode, [['work', 'Arbeiten: scharf, sendet nur Änderungen'], ['game', 'Spielen: flüssig, ständig Video']]);
  const quality = sel(p.quality >= 8 ? 9 : p.quality <= 4 ? 3 : 7, [[9, 'Beste'], [7, 'Ausgewogen'], [3, 'Sparsam']]);
  const video = sel(p.video, [['auto', 'Automatisch'], ['h265', 'H.265 (bessere Qualität bei gleicher Datenmenge)'], ['h264', 'H.264 (läuft überall)'], ['off', 'Nur Einzelbilder'], ['raw12', 'Unkomprimiert, halbe Farbauflösung (braucht viel Leitung)'], ['raw', 'Unkomprimiert, volle Farben (braucht sehr viel Leitung)']]);
  const height = sel(p.height, [[0, 'Wie der Monitor dort'], [2160, '2160p (4K)'], [1440, '1440p'], [1080, '1080p'], [900, '900p'], [720, '720p']]);
  const fps = sel(p.fps, [[0, 'Wie der Monitor hier'], [30, '30'], [60, '60'], [75, '75'], [90, '90'], [120, '120'], [144, '144'], [165, '165'], [240, '240']]);
  const kbit = el('input', { type: 'number', min: 0, max: 2000, step: 1, value: p.kbit ? p.kbit / 1000 : '', placeholder: 'automatisch' });
  const game = el('div', { class: 'two half' }, field('Auflösung', height), field('Bilder pro Sekunde', fps), field('Datenrate in Mbit/s', kbit, 'Höchstwert, bis 2000. Kommt ein Gerät nicht nach, wird sie von selbst gesenkt. Leer: wird berechnet'));
  const fit = el('input', { type: 'checkbox', checked: !!p.fit });
  const sync = () => { const g = mode.value === 'game'; game.hidden = !g; for (const o of video.options) o.hidden = g ? o.value === 'off' : o.value.startsWith('raw'); if (video.selectedOptions[0].hidden) video.value = 'auto'; const raw = video.value.startsWith('raw'); kbit.disabled = raw; quality.disabled = raw; const t = g ? loadText(get(), at) : ''; load.hidden = !t; load.textContent = t; };
  const get = () => ({ mode: mode.value, quality: +quality.value, video: video.value, height: +height.value, fps: +fps.value, kbit: Math.round(Math.min(2000, Math.max(0, +kbit.value || 0)) * 1000), fit: fit.checked }); const load = el('p', { class: 'dim load' });
  const node = el('div', { class: 'pform' }, field('Art', mode), el('div', { class: 'two half' }, field('Bildqualität', quality), field('Video-Codec', video)), game, load, el('label', { class: 'c' }, fit, el('span', {}, 'Auflösung dort an meinen Bildschirm anpassen', el('small', { class: 'dim' }, ' Füllt z. B. einen Ultrawide ganz aus; der Monitor dort zeigt so lange Balken. Nur Windows-PCs.')))); node.addEventListener('input', sync); node.addEventListener('change', () => { sync(); change(); }); sync(); // schon beim Tippen: Erschiene der Hinweis erst beim Klick auf den Knopf, rutschte der darunter weg
  return { node, get };
}
// Nur das merken, was vom Profil abweicht
export const diff = (p, v) => { const o = {}; for (const k of ['mode', 'quality', 'video', 'height', 'fps', 'kbit']) if (v[k] !== p[k]) o[k] = v[k]; if (!!v.fit !== !!p.fit) o.fit = !!v.fit; return Object.keys(o).length ? o : null; };
// Profil bearbeiten oder neu anlegen; liefert { profile }, { remove: true } oder null
export async function editProfile(p, { removable = true, title = 'Profil bearbeiten' } = {}) {
  const f = form(p); const name = el('input', { value: p.name || '', maxLength: 40, required: true, placeholder: 'z. B. Wohnzimmer 4K' }); const d = el('dialog', { class: 'pdlg' }); let out = null; const x = (b, v) => { b.onclick = () => { out = v; d.close(); }; return b; };
  const fm = el('form', {}, el('h1', {}, title), field('Name', name), f.node, el('div', { class: 'row wrap' }, removable && x(el('button', { type: 'button', class: 'flat danger' }, 'Löschen'), { remove: true }), el('span', { class: 'grow' }), x(el('button', { type: 'button', class: 'flat' }, 'Abbrechen'), null), el('button', { class: 'pri' }, 'Speichern')));
  fm.addEventListener('submit', (e) => { e.preventDefault(); out = { profile: { ...p, ...f.get(), name: name.value.trim() } }; d.close(); }); d.append(fm); document.body.append(d); d.showModal(); if (!p.name) name.focus();
  await new Promise((r) => d.addEventListener('close', r, { once: true })); d.remove(); return out;
}
