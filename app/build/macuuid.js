'use strict';
// macOS merkt sich die Erlaubnis „Lokales Netzwerk“ anhand der UUID im Hauptprogramm. Die von Electron ist bei
// allen Apps mit derselben Electron-Version gleich; dann kann die Rückfrage ausbleiben und der Zugriff gesperrt sein.
// Darum eine eigene, die über alle Versionen von RemoteLink gleich bleibt. Läuft vor dem Signieren.
const crypto = require('crypto'); const fs = require('fs'); const path = require('path');
function patch(b, id) {
  if (b.readUInt32LE(0) !== 0xfeedfacf) throw new Error('Unerwartetes Programmformat');
  let o = 32; for (let i = b.readUInt32LE(16); i > 0; i--) { if (b.readUInt32LE(o) === 0x1b) { const u = crypto.createHash('sha256').update(id).digest().subarray(0, 16); u[6] = (u[6] & 15) | 0x50; u[8] = (u[8] & 63) | 0x80; u.copy(b, o + 8); return u.toString('hex'); } o += b.readUInt32LE(o + 4); }
  throw new Error('Keine UUID gefunden');
}
exports.patch = patch;
exports.default = async (c) => {
  if (c.electronPlatformName !== 'darwin') return; const n = c.packager.appInfo.productFilename;
  const f = path.join(c.appOutDir, `${n}.app`, 'Contents', 'MacOS', n); const b = fs.readFileSync(f); console.log('  • Mac-UUID', patch(b, `${c.packager.appInfo.id}|${c.arch}`)); fs.writeFileSync(f, b);
};
