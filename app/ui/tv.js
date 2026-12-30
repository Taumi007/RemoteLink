// Auswahl der Fernseher, gemeinsam für das Hauptfenster und die Sitzung
import { el, toast } from './dom.js';
const since = (t) => { const d = new Date(typeof t === 'number' && t < 1e12 ? t * 1000 : t); return Number.isNaN(+d) ? '' : ` seit ${d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`; };
const sel = (label, val, opts, set) => { const s = el('select', {}, ...opts.map(([v, t]) => el('option', { value: v, selected: v === val }, t))); s.onchange = () => set(Number(s.value)); return el('label', { class: 'f grow' }, el('span', {}, label), s); };
// Bild- und Toneinstellungen; gelten ab der nächsten Übertragung
export function tvOptions(o, save) {
  const f = (k) => (v) => save({ [k]: v }).catch((e) => toast(e.message));
  return el('div', { class: 'row wrap' }, sel('Ton', o.audio, [[1, 'Fernseher + PC'], [2, 'Nur Fernseher'], [0, 'Nur PC']], f('audio')), sel('Auflösung', o.height, [[720, '720p'], [1080, '1080p'], [1440, '1440p'], [2160, '4K']], f('height')),
    sel('Bilder pro Sekunde', o.fps, [[30, '30'], [60, '60']], f('fps')), sel('Bildqualität', o.kbit, [[3000, 'Sparsam'], [8000, 'Ausgewogen'], [16000, 'Hoch'], [30000, 'Sehr hoch']], f('kbit')));
}
const info = (s) => (s ? ` · ${s.w}×${s.h}, ${s.fps} Bilder/s, ${s.delay} ms Puffer${s.muted ? ' · Der Fernseher erlaubt keinen Ton' : ''}` : '');
export async function tvList(call, box, startArgs) {
  const load = async () => {
    const [l, st] = await Promise.all([call('tv-displays'), call('tv-status').catch(() => ({}))]);
    if (!l.length) { box.replaceChildren(el('div', { class: 'empty' }, 'In Restaurant Signage ist noch kein Fernseher eingerichtet.')); return; }
    box.replaceChildren(...l.map((d) => {
      const act = (text, cls, wait, fn) => { const b = el('button', { class: cls }, text); b.onclick = async () => { b.disabled = true; b.textContent = wait; try { await fn(); } catch (e) { toast(e.message, 8000); } await load().catch((e) => toast(e.message)); setTimeout(() => { if (box.isConnected) load().catch(() => {}); }, 8000); }; return b; };
      return el('div', { class: 'item' }, el('span', { class: `dot${d.online ? ' on' : ''}`, title: d.online ? 'erreichbar' : 'nicht erreichbar' }), el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name), el('div', { class: 'sub' }, d.cast ? `Zeigt „${d.cast.title || 'PC'}“${since(d.cast.since)}${info(st[d.id])}` : [d.group, d.online ? '' : 'nicht erreichbar'].filter(Boolean).join(' · ') || 'Signage')),
        d.cast ? act('Beenden', '', 'Endet …', () => call('tv-stop', d.id)) : null, d.online ? act('Zeigen', 'pri', 'Startet …', () => call('tv-start', { displays: [d.id], ...startArgs() })) : null);
    }));
  };
  await load(); return load;
}
