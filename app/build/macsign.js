'use strict';
// macOS merkt sich Erlaubnisse (Bildschirmaufnahme, Mikrofon …) anhand der „designated requirement“ in der Signatur. Ohne
// gekaufte Apple-Signatur ist das die Prüfsumme des Programms, und jedes Update verliert sie: Der Schalter steht auf „ein“,
// gilt aber nur für die alte Fassung. Darum eine feste Bedingung. Läuft nach dem Signieren, nur für die äußere Hülle.
const { execFileSync } = require('child_process'); const path = require('path');
exports.default = async (c) => {
  if (c.electronPlatformName !== 'darwin') return; const a = path.join(c.appOutDir, `${c.packager.appInfo.productFilename}.app`); const id = c.packager.appInfo.id;
  execFileSync('codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements,flags,runtime', '--requirements', `=designated => identifier "${id}"`, a], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', a], { stdio: 'inherit' }); const r = execFileSync('codesign', ['-d', '-r-', a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (!r.includes(`designated => identifier "${id}"`)) throw new Error(`Feste Kennung fehlt: ${r}`); console.log('  • Mac-Kennung', r.trim());
};
