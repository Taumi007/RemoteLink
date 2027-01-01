import { Marks } from './marks.js';
const { call, on } = window.api; let t; const m = new Marks(document.querySelector('#c'), { empty: () => { clearTimeout(t); t = setTimeout(() => call('over-empty').catch(() => {}), 4000); } });
on('panel', (ev, d) => { if (ev === 'draw') { clearTimeout(t); m.add(d); } });
window.marks = m;
