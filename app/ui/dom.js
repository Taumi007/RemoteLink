// Kleine Helfer; Texte werden immer als Text eingesetzt, nie als HTML.
export const $ = (s) => document.querySelector(s);
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && !k.startsWith('aria')) e[k] = v; else e.setAttribute(k, v);
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false)); return e;
}
let t; export function toast(msg, ms = 5000) { let b = $('#toast'); if (!b) { b = el('div', { id: 'toast', role: 'status' }); document.body.append(b); } b.textContent = msg; b.hidden = false; clearTimeout(t); t = setTimeout(() => { b.hidden = true; }, ms); }
export const size = (n) => { if (n < 1000) return `${n} B`; const u = ['kB', 'MB', 'GB', 'TB']; let i = -1; do { n /= 1000; i++; } while (n >= 1000 && i < 3); return `${n.toLocaleString('de-AT', { maximumFractionDigits: n < 10 ? 1 : 0 })} ${u[i]}`; };
// Eingabetaste bestätigt: Der Browser nähme sonst den ersten Knopf, und das ist hier „Abbrechen“
document.addEventListener('keydown', (e) => {
  const f = e.key === 'Enter' && !e.isComposing && e.target.matches?.('dialog input:not([type=checkbox], [type=radio])') && e.target.form; const b = f && f.querySelector('button.pri'); if (!b || b.disabled) return; e.preventDefault(); f.requestSubmit(b);
});
