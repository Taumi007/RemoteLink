// Auswahl der Fernseher, gemeinsam für Hauptfenster, Sitzung und Infobereich
import { el, toast } from './dom.js';
const since = (t) => { const d = new Date(typeof t === 'number' && t < 1e12 ? t * 1000 : t); return Number.isNaN(+d) ? '' : ` seit ${d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`; };
const sel = (label, val, opts, set) => { const s = el('select', {}, ...opts.map(([v, t]) => el('option', { value: v, selected: v === val }, t))); s.onchange = () => Promise.resolve(set(s.value)).catch((e) => toast(e.message)); return el('label', { class: 'f grow' }, el('span', {}, label), s); };
export async function monitorSelect(call) {
  const ms = await call('tv-monitors').catch(() => null); if (!ms) return null;
  return el('select', { 'aria-label': 'Monitor' }, ...ms.map((m, i) => el('option', { value: m.id, selected: m.primary }, `Monitor ${i + 1} (${m.w}×${m.h})${m.primary ? ' – Hauptmonitor' : ''}`)), ...(ms.length > 1 ? [el('option', { value: '*' }, 'Alle Monitore')] : []));
}
export function soundSelect(o, speakers, save, hint = '') {
  const l = [['1', 'Fernseher + PC'], ['2', 'Nur Fernseher'], ['0', 'Nur PC'], ...speakers.map((s) => [`s:${s.id}`, `Sonos: ${s.name}`])]; if (o.speaker && !speakers.some((s) => s.id === o.speaker.id)) l.push([`s:${o.speaker.id}`, `Sonos: ${o.speaker.name} (nicht da)`]);
  const s = sel('Ton', o.speaker ? `s:${o.speaker.id}` : String(o.audio), l, (v) => save(v.startsWith('s:') ? { speaker: { id: v.slice(2), name: speakers.find((s) => s.id === v.slice(2))?.name || '' } } : { audio: Number(v), speaker: null }));
  if (hint) s.append(el('small', { class: 'dim' }, hint)); return s;
}
export const wideBox = (o, save) => { const i = el('input', { type: 'checkbox', checked: !!o.wide }); i.onchange = () => Promise.resolve(save({ wide: i.checked })).catch((e) => toast(e.message)); return el('label', { class: 'c wide' }, i, el('span', {}, 'PC so lange auf 16:9 umstellen', el('small', { class: 'dim' }, ' Der Fernseher zeigt dann Vollbild ohne Balken, auch von einem Ultrawide-Monitor. Danach gilt wieder die alte Auflösung.'))); };
// Bildeinstellungen; gelten ab der nächsten Übertragung
export function tvOptions(o, save) {
  const n = (k) => (v) => save({ [k]: Number(v) }); const t = (l) => l.map(([v, x]) => [String(v), x]);
  return [sel('Auflösung', String(o.height), t([[720, '720p'], [1080, '1080p'], [1440, '1440p'], [2160, '4K']]), n('height')), sel('Bilder pro Sekunde', String(o.fps), t([[15, '15'], [30, '30'], [60, '60']]), n('fps')), sel('Bildqualität', String(o.kbit), t([[3000, 'Sparsam'], [8000, 'Ausgewogen'], [16000, 'Hoch'], [30000, 'Sehr hoch']]), n('kbit')), wideBox(o, save)];
}
function info(s) {
  if (!s || !s.mode) return ''; if (s.mode !== 'video') return `Einzelbilder ohne Ton: ${s.mode}`; if (!s.tv) return 'Video startet …';
  return `${s.tv.w}×${s.tv.h} · Fernseher ${s.tv.fps} Bilder/s${s.pc ? ` · PC ${s.pc.fps} (${s.pc.hw ? 'Hardware' : 'Software'})` : ''} · ${s.tv.delay} ms Puffer${s.tv.muted ? ' · Der Fernseher erlaubt keinen Ton' : ''}`;
}
// Link für einen beliebigen Browser im Netz kopieren
export function linkRow(call, args) {
  const b = el('button', {}, 'Link kopieren'); const x = el('button', { class: 'flat', hidden: true }, 'Kopierte Links beenden');
  b.onclick = async () => { b.disabled = true; try { await call('tv-link', args()); x.hidden = false; toast('Link kopiert. Er gilt 15 Minuten und nur für das erste Gerät, das ihn öffnet.', 8000); } catch (e) { toast(e.message, 8000); } b.disabled = false; };
  x.onclick = async () => { try { await call('tv-links-stop'); x.hidden = true; toast('Die kopierten Links gelten nicht mehr.'); } catch (e) { toast(e.message); } };
  return el('div', { class: 'row wrap' }, b, x, el('span', { class: 'dim' }, 'Zum Ansehen im Browser eines anderen Geräts im Netz'));
}
// Beim ersten Mal zeigt der Fernseher eine PIN; danach kennt er diesen PC
function askPin(call, p) {
  const i = el('input', { inputMode: 'numeric', maxLength: 8, autocomplete: 'off', required: true, 'aria-label': 'PIN' }); const go = el('button', { class: 'pri' }, 'Verbinden'); const no = el('button', { type: 'button', class: 'flat' }, 'Abbrechen');
  const f = el('form', {}, el('h1', {}, 'PIN eingeben'), el('p', {}, `„${p.name}“ zeigt jetzt eine PIN. Das ist nur beim ersten Mal nötig.`), el('label', { class: 'f' }, el('span', {}, 'PIN'), i), el('div', { class: 'row' }, el('span', { class: 'grow' }), no, go)); const d = el('dialog', { id: 'pind' }, f); document.body.append(d);
  return new Promise((res, rej) => {
    const end = (g, x) => { d.remove(); g(x); }; const cancel = () => { call('tv-pin', p.id, null).catch(() => {}); end(res, null); }; no.onclick = cancel; d.addEventListener('cancel', (e) => { e.preventDefault(); if (!go.disabled) cancel(); });
    f.onsubmit = async (e) => { e.preventDefault(); go.disabled = no.disabled = true; go.textContent = 'Verbinde …'; try { end(res, await call('tv-pin', p.id, i.value)); } catch (x) { end(rej, x); } }; d.showModal(); i.focus();
  });
}
export async function tvList(call, box, startArgs, got) {
  let timer = 0;
  const load = async () => {
    clearTimeout(timer); const [r, st] = await Promise.all([call('tv-displays'), call('tv-status').catch(() => ({}))]); const l = r.displays; if (got) got(r);
    if (!l.length) { box.replaceChildren(el('div', { class: 'empty' }, 'Noch kein Fernseher gefunden. Geräte mit Google Cast oder AirPlay erscheinen von selbst, wenn sie im gleichen Netz eingeschaltet sind.')); return; }
    box.replaceChildren(...(r.error ? [el('div', { class: 'empty bad' }, `Home Assistant: ${r.error}`)] : []), ...l.map((d) => {
      const act = (text, cls, wait, fn) => { const b = el('button', { class: cls }, text); b.onclick = async () => { b.disabled = true; b.textContent = wait; try { let x = await fn(); if (x && x.pin) x = await askPin(call, x.pin); if (x && x.note) toast(x.note, 8000); } catch (e) { toast(e.message, 8000); } await load().catch((e) => toast(e.message)); }; return b; };
      const live = d.cast && info(st[d.id]);
      return el('div', { class: 'item' }, el('span', { class: `dot${d.online ? ' on' : ''}`, title: d.online ? 'erreichbar' : 'nicht erreichbar' }), el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name), el('div', { class: 'sub' }, d.cast ? `Zeigt „${d.cast.title || 'PC'}“${since(d.cast.since)}` : [d.group, d.online ? '' : 'nicht erreichbar'].filter(Boolean).join(' · ') || 'Signage'), live ? el('div', { class: 'sub live', title: live }, live) : null, d.note ? el('div', { class: 'sub bad' }, d.note) : null),
        d.manual && !d.cast ? act('Entfernen', 'flat', 'Entfernt …', () => call('tv-remove', d.id)) : null,
        d.cast ? act('Beenden', '', 'Endet …', () => call('tv-stop', d.id)) : null, d.online ? act('Zeigen', 'pri', 'Startet …', () => call('tv-start', { displays: [d.id], ...startArgs() })) : null);
    }));
    // Solange etwas läuft, die Messwerte frisch halten
    if (l.some((d) => d.cast)) timer = setTimeout(function again() { if (!box.isConnected) return; if (document.hidden || box.querySelector('button:disabled') || !box.offsetParent) { timer = setTimeout(again, 3000); return; } load().catch(() => {}); }, 3000);
  };
  await load(); return load;
}
