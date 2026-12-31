// Unterschreibt eine Veröffentlichung: SIGN_KEY=<Inhalt der Datei von ssh-keygen> node build/sign.js <Ordner> <Version>
// Mit SIGN_TEST=1 darf es ein beliebiger Schlüssel sein (nur für Tests).
const crypto = require('crypto'); const fs = require('fs'); const path = require('path'); const S = require('../src/signed');
function parse(text) {
  const b = Buffer.from(String(text).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64'); const magic = 'openssh-key-v1\0'; if (b.toString('latin1', 0, magic.length) !== magic) throw new Error('SIGN_KEY ist kein Schlüssel von ssh-keygen. Bitte die ganze Datei einfügen.');
  let o = magic.length; const str = (x = b) => { const n = x.readUInt32BE(o); const r = x.subarray(o + 4, o + 4 + n); o += 4 + n; return r; };
  if (str().toString() !== 'none') throw new Error('Der Schlüssel hat ein Passwort. Bitte einen ohne Passwort erzeugen.'); str(); str(); o += 4; str(); const p = str(); o = 8; if (str(p).toString() !== 'ssh-ed25519') throw new Error('Der Schlüssel ist nicht vom Typ ed25519.'); const raw = str(p); const seed = str(p).subarray(0, 32);
  return { raw: raw.toString('base64'), key: crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url'), d: seed.toString('base64url') }, format: 'jwk' }) };
}
async function sign(dir, version, text, test) {
  const { raw, key } = parse(text); if (!test && !S.KEY.split(',').includes(raw)) throw new Error('SIGN_KEY passt nicht zum Schlüssel, den die App kennt.');
  let body = `RemoteLink ${version}\n`; for (const n of fs.readdirSync(dir).sort()) if (n !== S.FILE && fs.statSync(path.join(dir, n)).isFile()) body += `${await S.hash(path.join(dir, n))}  ${n}\n`;
  const out = `${crypto.sign(null, Buffer.from(body), key).toString('base64')}\n${body}`; S.read(out, version, raw); fs.writeFileSync(path.join(dir, S.FILE), out); return raw;
}
module.exports = { parse, sign };
if (require.main === module) {
  const run = async () => { if (!process.env.SIGN_KEY) throw new Error('Das Geheimnis SIGN_KEY fehlt bei GitHub (Settings → Secrets and variables → Actions).'); if (process.argv[2] === '--public') { console.log(parse(process.env.SIGN_KEY).raw); return; } await sign(process.argv[2], process.argv[3], process.env.SIGN_KEY, !!process.env.SIGN_TEST); console.log('ok unterschrieben'); };
  run().catch((e) => { console.error(`FEHLER ${e.message}`); process.exit(1); });
}
