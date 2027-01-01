import { el } from './dom.js';
// Chatverlauf mit Eingabezeile, auf beiden Seiten gleich. mine: Welche Zeilen stammen von hier?
export function chatBox({ mine, send, hint }) {
  const log = el('div', { class: 'clog sel', role: 'log', 'aria-label': 'Chat' }); const i = el('input', { maxLength: 2000, placeholder: hint || 'Nachricht', 'aria-label': 'Nachricht' }); const f = el('form', { class: 'row cin' }, i, el('button', { class: 'pri' }, 'Senden'));
  f.onsubmit = async (e) => { e.preventDefault(); const t = i.value.trim(); if (!t) return; i.value = ''; if (await send(t) === false) i.value = t; }; const box = el('div', { class: 'chat' }, log, f);
  const time = (at) => new Date(at).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
  const add = (m) => { const end = log.scrollHeight - log.scrollTop - log.clientHeight < 40; log.append(el('div', { class: `cmsg${m.here === mine ? ' me' : ''}` }, el('span', {}, m.text), el('small', { class: 'dim' }, time(m.at)))); while (log.children.length > 200) log.firstChild.remove(); if (end) log.scrollTop = log.scrollHeight; };
  return { box, add, focus: () => i.focus(), bottom: () => { log.scrollTop = log.scrollHeight; } };
}
