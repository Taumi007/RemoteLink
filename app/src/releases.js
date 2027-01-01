'use strict';
// Sucht in der Liste der Veröffentlichungen von GitHub die höchste Version, Vorabversionen eingeschlossen.
const num = (r) => { const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(r.tag_name || ''); return m && m.slice(1).map(Number); };
const more = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
function pick(list) { let best = null; for (const r of Array.isArray(list) ? list : []) if (!r.draft && num(r) && (r.assets || []).some((a) => a.name === 'signiert.txt') && (!best || more(num(r), num(best)))) best = r; return best; }
module.exports = { pick };
