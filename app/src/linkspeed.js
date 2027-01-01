'use strict';
// Geschwindigkeit der Netzwerkkarte, über die eine Verbindung läuft, in Mbit/s; 0 = unbekannt (z. B. WLAN am Mac)
const os = require('os'); const fs = require('fs'); const { execFile } = require('child_process');
const run = (c, a) => new Promise((r) => execFile(c, a, { timeout: 8000, windowsHide: true }, (e, o) => r(e ? '' : String(o))));
const plain = (ip) => String(ip || '').replace(/^::ffff:/, '').replace(/%.*/, '');
// Zeile „media: autoselect (10Gbase-T <full-duplex>)“ von ifconfig
function parseMac(t) { const m = /media:.*?\(?\b(\d+(?:\.\d+)?)(G?)base/i.exec(t); return m ? Math.round(m[1] * (m[2] ? 1000 : 1)) : 0; }
async function linkSpeed(ip, platform = process.platform) {
  ip = plain(ip); const nic = Object.entries(os.networkInterfaces()).find(([, l]) => l.some((a) => plain(a.address) === ip)); if (!nic || nic[1].some((a) => a.internal)) return 0;
  if (platform === 'darwin') return parseMac(await run('/sbin/ifconfig', [nic[0]]));
  if (platform === 'win32') { const n = Number((await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-NetIPAddress -IPAddress '${ip}' | Get-NetAdapter).TransmitLinkSpeed`])).trim()); return n > 0 && n < 1e15 ? Math.round(n / 1e6) : 0; }
  try { return Math.max(0, Number(fs.readFileSync(`/sys/class/net/${nic[0]}/speed`, 'utf8')) || 0); } catch { return 0; }
}
module.exports = { linkSpeed, parseMac };
