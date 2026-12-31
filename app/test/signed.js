// Unterschriebene Updates: node test/signed.js
const assert = require('assert'); const { execFileSync } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path'); const S = require('../src/signed'); const B = require('../build/sign');
(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-sig-')); const mk = (n) => { execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', path.join(d, n)]); return fs.readFileSync(path.join(d, n), 'utf8'); }; const k1 = mk('a'); const k2 = mk('b');
  assert.equal(B.parse(k1).raw, Buffer.from(fs.readFileSync(path.join(d, 'a.pub'), 'utf8').split(' ')[1], 'base64').subarray(-32).toString('base64')); assert.equal(B.parse(k1.replace(/\n/g, '\r\n')).raw, B.parse(k1).raw);
  const f = path.join(d, 'dist'); fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'x.exe'), 'abc'); await assert.rejects(B.sign(f, '2.0.0', k1), /passt nicht/); const raw = await B.sign(f, '2.0.0', k1, true); const t = fs.readFileSync(path.join(f, S.FILE), 'utf8'); const other = B.parse(k2).raw;
  assert.equal(S.read(t, '2.0.0', raw)['x.exe'], await S.hash(path.join(f, 'x.exe'))); assert.equal(Object.keys(S.read(t, '2.0.0', `${other},${raw}`)).length, 1);
  for (const [a, v, k] of [[t, '2.0.1', raw], [t, '2.0.0', other], [t, '2.0.0', ''], [t.replace('x.exe', 'y.exe'), '2.0.0', raw], ['', '2.0.0', raw], ['abc', '2.0.0', raw]]) assert.throws(() => S.read(a, v, k), (e) => !!e.show);
  await assert.rejects(S.load(async () => new Response('', { status: 404 }), 'http://x/', '2.0.0', raw), /nicht unterschrieben/);
  // App und Server müssen denselben Schlüssel kennen und dieselbe Datei verstehen
  const go = path.join(__dirname, '../../server/update.go'); assert.equal(/var updateKey = "(.*)"/.exec(fs.readFileSync(go, 'utf8'))[1], S.KEY); assert.throws(() => B.parse('quatsch'), /kein Schlüssel/); console.log('ok Unterschrift der Updates');
})().catch((e) => { console.error('FEHLER', e.stack); process.exit(1); });
