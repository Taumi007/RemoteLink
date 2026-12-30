import { $, el, toast } from './dom.js'; import { tvList, monitorSelect, soundSelect } from './tv.js';
const { call, on } = window.api; let load = null;
async function draw() {
  const list = $('#list'); const fail = (e) => list.replaceChildren(el('div', { class: 'empty bad' }, e.message)); const s = await call('tv-state');
  if (!s.configured) { $('#opts').replaceChildren(); list.replaceChildren(el('div', { class: 'empty' }, 'Verbinde RemoteLink zuerst unter „Fernseher“ mit Home Assistant.')); return; }
  const mon = await monitorSelect(call); const sound = el('div', { class: 'grow' }); $('#opts').replaceChildren(el('div', { class: 'row' }, mon ? el('label', { class: 'f grow' }, el('span', {}, 'Bildschirm'), mon) : el('p', { class: 'dim' }, 'Unter „Dieser PC“ muss die Freigabe eingeschaltet sein.'), sound));
  try { load = await tvList(call, list, () => ({ monitor: mon ? mon.value : '' }), (d) => sound.replaceChildren(soundSelect(s.options, d.speakers, (o) => call('tv-options', o)))); } catch (e) { fail(e); }
}
$('#open').onclick = () => call('open-home').catch((e) => toast(e.message)); document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.close(); }); on('home', () => draw().catch((e) => toast(e.message))); draw().catch((e) => toast(e.message));
