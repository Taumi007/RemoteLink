'use strict';
// Hat jemand am Mac Strg und Cmd getauscht (Systemeinstellungen → Tastatur → Sondertasten)? macOS merkt es
// sich je Tastatur als Paare aus Quelle und Ziel: E0/E4 = Strg links/rechts, E3/E7 = Cmd links/rechts.
const { execFile } = require('child_process');
function parse(text) {
  for (const m of text.matchAll(/modifiermapping\.[^=]*=\s*\(([\s\S]*?)\n\s*\);/g)) {
    const to = {}; for (const p of m[1].split('}')) { const s = /MappingSrc\s*=\s*"?(\d+)/.exec(p); const d = /MappingDst\s*=\s*"?(\d+)/.exec(p); if (s && d) to[Number(s[1]) & 0xff] = Number(d[1]) & 0xff; }
    const ctrl = to[0xe0] ?? to[0xe4]; const cmd = to[0xe3] ?? to[0xe7]; if ([0xe3, 0xe7].includes(ctrl) && [0xe0, 0xe4].includes(cmd)) return true;
  }
  return false;
}
const swapped = () => new Promise((res) => { if (process.platform !== 'darwin') { res(false); return; } execFile('/usr/bin/defaults', ['-currentHost', 'read', '-g'], { timeout: 3000, maxBuffer: 8e6 }, (e, out) => res(!e && parse(String(out)))); });
module.exports = { swapped, parse };
