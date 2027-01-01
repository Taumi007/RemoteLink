import { $, el, toast } from './dom.js'; import { chatBox } from './chatlog.js'; import { Talk } from './talk.js'; import { Cam } from './cam.js'; import { RecBox } from './recbox.js';
const { call, on, panelVoice } = window.api; const fail = (e) => toast(e.message); const cards = new Map(); let S = await call('panel-init'); let small = S.small; let talk = null; let talkId = 0; let cam = null;
const name = (v) => v.name || v.host; const since = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'gerade eben' : m < 60 ? `seit ${m} min` : `seit ${Math.floor(m / 60)} h ${m % 60} min`; };

function card(v) {
  const sub = el('div', { class: 'dim sub' }); const box = (k, t) => { const i = el('input', { type: 'checkbox' }); i.onchange = () => { const r = Object.fromEntries(['control', 'files', 'clip'].map((x) => [x, c.r[x].checked])); call('panel-rights', v.id, r).catch((e) => { fail(e); update(c.v); }); }; c.r[k] = i; return el('label', { class: 'c' }, i, el('span', {}, t)); };
  const c = { v, r: {}, sub, cams: el('div', { class: 'cams', hidden: true }) }; c.title = el('b', {}); c.voice = el('div', { class: 'row wrap' }); c.chat = chatBox({ mine: true, hint: 'Nachricht schreiben', send: (t) => call('panel-chat', v.id, t).catch((e) => { fail(e); return false; }) });
  c.box = el('div', { class: 'vis' }, el('div', {}, c.title, sub), el('div', { class: 'rights' }, box('control', 'Darf bedienen'), box('files', 'Dateien'), box('clip', 'Zwischenablage')),
    el('div', { class: 'row' }, el('button', { class: 'danger', onclick: () => call('panel-end', v.id, 0).catch(fail) }, 'Trennen'), el('button', { title: 'Trennt und lässt dieses Gerät 10 Minuten nicht mehr herein', onclick: () => call('panel-end', v.id, 10).catch(fail) }, '10 min sperren')), c.voice, c.cams, c.chat.box);
  for (const m of S.chat[v.id] || []) c.chat.add(m); return c;
}
function update(v) {
  let c = cards.get(v.id); if (!c) { c = card(v); cards.set(v.id, c); $('#who').append(c.box); c.chat.bottom(); } c.v = v; c.title.textContent = name(v); c.sub.textContent = `${v.name ? `${v.host}, ` : ''}${since(v.since)}${v.guest ? ', ohne Passwort' : ''}`;
  for (const k of ['control', 'files', 'clip']) { c.r[k].checked = v[k]; c.r[k].disabled = S.capped; } const ring = (on, t, cls) => el('button', { class: cls, onclick: () => call('panel-call', v.id, on).catch(fail) }, t);
  const key = `${v.call}${talk && talkId === v.id ? `${talk.muted}${!!cam?.stream}` : ''}${rec.busy}`; if (c.key === key) return; c.key = key;
  c.voice.replaceChildren(...(v.call === 'in' ? [el('span', { class: 'grow ring' }, 'Möchte mit dir sprechen'), ring(true, 'Annehmen', 'pri'), ring(false, 'Ablehnen', '')] : v.call === 'out' ? [el('span', { class: 'grow dim' }, 'Ruft an …'), ring(false, 'Abbrechen', '')] : v.call === 'on' ? [el('span', { class: 'grow ok' }, 'Gespräch läuft'), el('button', { onclick: () => { if (talk) { talk.muted = !talk.muted; update(c.v); } }, 'aria-pressed': !!talk?.muted }, talk?.muted ? 'Ton an' : 'Stumm'), el('button', { 'aria-pressed': !!cam?.stream, onclick: flip }, cam?.stream ? 'Kamera aus' : 'Kamera'), ring(false, 'Auflegen', 'danger')] : [ring(true, 'Sprechen', '')]), ...(rec.busy || (v.call && v.call !== 'on') ? [] : [el('button', { onclick: () => { recId = v.id; rec.open(); } }, 'Aufnehmen')]));
}
async function flip() { if (cam?.stream) { cam.stop(); return; } try { await call('panel-cam'); await cam?.start(); } catch (e) { fail(e); } }
function cams() { const c = cards.get(talkId); if (!c) return; c.cams.hidden = !(cam && !cam.dead && (cam.seen || cam.mine)); c.cams.replaceChildren(...(c.cams.hidden ? [] : [cam.seen && cam.cv, cam.mine].filter(Boolean))); c.cams.classList.toggle('only', !cam?.seen); room(); update(c.v); }
function room() { const c = cards.get(talkId); call('panel-grow', (!!c && !c.cams.hidden) || (rec.v.st !== '' && rec.v.st !== 'run')).catch(() => {}); }
let recId = 0; const rec = new RecBox({ box: $('#recw'), there: 'am steuernden Gerät', call: (k, ...a) => (k === 'ask' ? call('panel-rec-ask', recId, ...a) : call(`panel-rec-${k}`, ...a)) });
function voice() {
  const v = S.list.find((x) => x.call === 'on'); if (talk && (!v || v.id !== talkId)) { talk.stop(); talk = null; cam.end(); cam = null; }
  if (v && !talk) { talkId = v.id; talk = new Talk({ send: (d) => panelVoice(v.id, d), note: toast }); talk.start().catch((e) => toast(`Gespräch: ${e.message}`)); window.talk = talk; cam = new Cam({ send: (d) => panelVoice(v.id, d, 2), note: toast, show: cams }); window.cam = cam; }
}
function draw() {
  voice(); for (const [id, c] of cards) if (!S.list.some((v) => v.id === id)) { c.box.remove(); cards.delete(id); } S.list.forEach(update); const one = S.list.length === 1;
  $('#title').textContent = small ? `${S.list.map(name).join(', ')}` : one ? 'Fernzugriff aktiv' : `${S.list.length} Geräte sind verbunden`; document.body.classList.toggle('small', small); $('#endall').hidden = !small; $('#fold').textContent = small ? '▢' : '–'; $('#fold').title = small ? 'Vergrößern' : 'Verkleinern'; $('#close').hidden = S.show || small;
}
const fold = (v) => { small = v; draw(); call('panel-fold', v).catch(fail); };
$('#fold').onclick = () => fold(!small); $('#close').onclick = () => call('panel-hide').catch(fail); $('#endall').onclick = () => S.list.forEach((v) => call('panel-end', v.id, 0).catch(fail));
on('panel', (ev, d) => {
  if (ev === 'cam') { const v = new DataView(d.buffer, d.byteOffset, d.byteLength); if (cam && v.getUint32(0) === talkId) cam.push(d.subarray(4)); return; }
  if (ev === 'rec') { recId = d.id; if (d.st === 'asked' && small) fold(false); rec.set(d); room(); S.list.forEach(update); return; }
  if (ev === 'people') { S = { ...d, chat: {} }; if (small && d.list.some((v) => v.call === 'in')) fold(false); draw(); } else if (ev === 'chat') { cards.get(d.id)?.chat.add(d); if (!d.here && small) fold(false); } else if (ev === 'voice') { const v = new DataView(d.buffer, d.byteOffset, d.byteLength); if (talk && v.getUint32(0) === talkId) talk.push(d.subarray(4)); } else if (ev === 'error') { toast(d, 7000); S.list.forEach(update); }
});
setInterval(() => S.list.forEach((v) => cards.has(v.id) && update(v)), 20000); draw(); S.chat = {}; if (S.rec?.st) { recId = S.rec.id; rec.set(S.rec); room(); S.list.forEach(update); }
