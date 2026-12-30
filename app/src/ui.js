'use strict';
// Liefert die Oberfläche über app://ui/ aus.
const fs = require('fs'); const path = require('path');
const UI = path.join(__dirname, '..', 'ui'); const NOVNC = path.join(__dirname, '..', 'node_modules', '@novnc', 'novnc');
const LAME = path.join(__dirname, '..', 'node_modules', '@breezystack', 'lamejs', 'dist', 'lamejs.js');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'";
exports.serve = (ses) => ses.protocol.handle('app', async (req) => {
  const u = new URL(req.url); let base = UI; let p = decodeURIComponent(u.pathname);
  if (p.startsWith('/novnc/')) { base = NOVNC; p = p.slice(6); }
  if (p === '/lame.js') { base = path.dirname(LAME); p = `/${path.basename(LAME)}`; }
  const f = path.normalize(path.join(base, p));
  if (u.host !== 'ui' || !f.startsWith(base + path.sep)) return new Response('', { status: 404 });
  try { return new Response(await fs.promises.readFile(f), { headers: { 'content-type': `${MIME[path.extname(f)] || 'application/octet-stream'}; charset=utf-8`, 'content-security-policy': CSP } }); } catch { return new Response('', { status: 404 }); }
});
