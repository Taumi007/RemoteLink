'use strict';
// Bildprofile: global gespeichert, jede Verbindung wählt eines und kann einzelne Werte abändern.
const NUM = { quality: [0, 9], height: [0, 4320], fps: [0, 480], kbit: [0, 2000000] };
const BUILTIN = [
  { id: 'spielen', name: 'Spielen (LAN)', mode: 'game', quality: 9, video: 'auto', height: 0, fps: 0, kbit: 0 },
  { id: 'voll', name: 'Volle Leistung (LAN)', mode: 'work', quality: 9, video: 'auto', height: 0, fps: 0, kbit: 0 },
  { id: 'mittel', name: 'Ausgewogen (WLAN)', mode: 'work', quality: 7, video: 'auto', height: 0, fps: 0, kbit: 0 },
  { id: 'sparsam', name: 'Sparsam (VPN)', mode: 'work', quality: 3, video: 'auto', height: 1080, fps: 30, kbit: 0 },
];
// Nur bekannte Felder mit brauchbaren Werten; partial: fehlende bleiben weg
function clean(p, partial = false) {
  const o = {}; for (const [k, [a, b]] of Object.entries(NUM)) if (Number.isFinite(p[k])) o[k] = Math.min(b, Math.max(a, Math.round(p[k])));
  if (['work', 'game'].includes(p.mode)) o.mode = p.mode; if (['auto', 'h264', 'h265', 'off', 'raw', 'raw12'].includes(p.video)) o.video = p.video; if (typeof p.fit === 'boolean') o.fit = p.fit;
  return partial ? o : { mode: 'work', quality: 7, video: 'auto', height: 0, fps: 0, kbit: 0, fit: false, ...o };
}
const all = (s) => (Array.isArray(s.profiles) && s.profiles.length ? s.profiles : BUILTIN);
const standard = (s) => (all(s).find((p) => p.id === s.profile) || all(s).find((p) => p.id === 'mittel') || all(s)[0]).id;
function setAll(list) {
  const ids = new Set(); const l = (Array.isArray(list) ? list : []).slice(0, 30).map((p) => ({ id: String(p.id).slice(0, 40), name: String(p.name || '').trim().slice(0, 40) || 'Ohne Namen', ...clean(p) })).filter((p) => p.id && !ids.has(p.id) && ids.add(p.id));
  if (!l.length) throw new Error('Mindestens ein Profil muss bleiben.'); return l;
}
// Ältere Fassungen merkten sich Güte und Codec einzeln je Verbindung
function migrate(c) {
  if (c.quality === undefined && c.video === undefined) return false; const t = {};
  if (c.quality !== undefined && c.quality !== 7 && !c.profile) c.profile = c.quality >= 9 ? 'voll' : 'sparsam'; if (c.video && c.video !== 'auto') t.video = c.video; if (Object.keys(t).length) c.tune = { ...t, ...c.tune };
  delete c.quality; delete c.video; return true;
}
module.exports = { BUILTIN, clean, all, standard, setAll, migrate };
