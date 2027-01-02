'use strict';
// Echte Pixel eines Bildschirms. macOS malt skaliert in einer anderen Größe (3840×1600 „wie 2560×1067“ wird 5120×2134);
// diese Größe am anderen PC einzustellen, kostet nur Zeit und bringt kein schärferes Bild. Auch wenn macOS kleiner malt
// (3200×1334 auf demselben Monitor), zählt der Monitor.
const { execFileSync } = require('child_process'); const path = require('path'); const seen = new Map();
const exe = () => process.env.REMOTELINK_BILD || path.join(process.resourcesPath || '', 'remotelink-bild');
const ask = (id) => execFileSync(exe(), ['nativ', String(id)], { timeout: 2000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
function parse(text) { const m = /^(\d+) (\d+)\s*$/.exec(text || ''); return m && +m[1] >= 640 && +m[2] >= 480 ? [+m[1], +m[2]] : null; }
function size(d, platform, get = ask) {
  const now = [Math.round(d.size.width * d.scaleFactor), Math.round(d.size.height * d.scaleFactor)]; if (platform !== 'darwin') return now;
  const k = `${d.id} ${now}`; if (!seen.has(k)) { let n = null; try { n = parse(get(d.id)); } catch {} seen.set(k, n); }
  let n = seen.get(k); if (!n) return now; if ((n[0] > n[1]) !== (now[0] > now[1])) n = [n[1], n[0]]; // hochkant gestellt
  return Math.abs(n[0] / n[1] / (now[0] / now[1]) - 1) < 0.02 ? n : now; // nur bei gleicher Form
}
module.exports = { size, parse };
