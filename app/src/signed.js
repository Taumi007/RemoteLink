'use strict';
// Unterschriebene Veröffentlichungen: „signiert.txt“ enthält in Zeile 1 die Unterschrift (Ed25519), in Zeile 2
// „RemoteLink <Version>“ und danach die SHA-256-Werte aller Dateien. Gegenstück am Server: server/update.go
const crypto = require('crypto'); const fs = require('fs');
const KEY = 'KYIp4ISGuhTxqqo91D/fLUEBjSP4et5ELag1mtHIIsk='; // öffentlicher Schlüssel, bei einem Wechsel mehrere mit Komma; muss gleich sein wie updateKey in update.go
const FILE = 'signiert.txt';
const pub = (raw) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(raw, 'base64').toString('base64url') }, format: 'jwk' });
const bad = (m) => Object.assign(new Error(m), { show: m });

// Liefert { Dateiname: SHA-256 } oder wirft
function read(text, version, keys = KEY) {
  const i = text.indexOf('\n'); const body = Buffer.from(text.slice(i + 1)); const sig = Buffer.from(text.slice(0, Math.max(0, i)), 'base64');
  if (!keys.split(',').filter(Boolean).some((k) => crypto.verify(null, body, pub(k), sig))) throw bad('Die Unterschrift des Updates stimmt nicht.');
  const [head, ...l] = body.toString().split('\n'); if (head !== `RemoteLink ${version}`) throw bad('Die Unterschrift gehört zu einer anderen Version.');
  return Object.fromEntries(l.filter(Boolean).map((x) => { const [h, n] = x.split('  '); return [n, h]; }));
}
async function load(fetch, base, version, keys) {
  const r = await fetch(base + FILE, { credentials: 'omit', signal: AbortSignal.timeout(20000) }); if (r.status === 404) throw bad('Dieses Update ist nicht unterschrieben.'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return read(await r.text(), version, keys);
}
async function hash(file) { const h = crypto.createHash('sha256'); for await (const b of fs.createReadStream(file)) h.update(b); return h.digest('hex'); }
module.exports = { KEY, FILE, read, load, hash, bad };
