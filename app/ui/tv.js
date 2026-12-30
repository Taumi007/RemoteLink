// Auswahl der Fernseher, gemeinsam für das Hauptfenster und die Sitzung
import { el, toast } from './dom.js';
const since = (t) => { const d = new Date(typeof t === 'number' && t < 1e12 ? t * 1000 : t); return Number.isNaN(+d) ? '' : ` seit ${d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`; };
export async function tvList(call, box, startArgs) {
  const load = async () => {
    const l = await call('tv-displays');
    if (!l.length) { box.replaceChildren(el('div', { class: 'empty' }, 'In Restaurant Signage ist noch kein Fernseher eingerichtet.')); return; }
    box.replaceChildren(...l.map((d) => {
      const act = (text, cls, wait, fn) => { const b = el('button', { class: cls }, text); b.onclick = async () => { b.disabled = true; b.textContent = wait; try { await fn(); } catch (e) { toast(e.message, 8000); } await load().catch((e) => toast(e.message)); }; return b; };
      return el('div', { class: 'item' }, el('span', { class: `dot${d.online ? ' on' : ''}`, title: d.online ? 'erreichbar' : 'nicht erreichbar' }), el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name), el('div', { class: 'sub' }, d.cast ? `Zeigt „${d.cast.title || 'PC'}“${since(d.cast.since)}` : [d.group, d.online ? '' : 'nicht erreichbar'].filter(Boolean).join(' · ') || 'Signage')),
        d.cast ? act('Beenden', '', 'Endet …', () => call('tv-stop', d.id)) : null, d.online ? act('Zeigen', 'pri', 'Startet …', () => call('tv-start', { displays: [d.id], ...startArgs() })) : null);
    }));
  };
  await load(); return load;
}
