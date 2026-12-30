// Protokolltest gegen einen laufenden Server:
//   node test/proto.js <host> <port> <passwort> <leerer Testordner auf dem Ziel>
// Es wird nur innerhalb des angegebenen Testordners geschrieben und gelöscht.
const A = require('../src/link'); const crypto = require('crypto'); const assert = require('assert');
const [,, host, port, password, dir] = process.argv; const T = { host, port: +port, password };
(async () => {
  await assert.rejects(A.open({ ...T, password: 'falsch' }, 'test'), (e) => e.code === 'auth'); console.log('ok falsches Passwort abgelehnt');
  const t = await A.open(T, 'test'); console.log('ok Anmeldung', JSON.stringify(t.info.monitors)); t.sock.destroy();
  const f = await A.Files.connect(T);
  console.log('Orte', f.places.map((p) => `${p.name}=${p.path}`).join(' | '), '| Wurzel', (await f.list('')).map((d) => d.name).join(' '));
  assert.deepEqual(await f.list(dir), [], 'Testordner muss leer sein');
  const sub = dir + f.sep + 'Tüst'; await f.mkdir(sub);
  const big = crypto.randomBytes(9e6 + 7); const p = sub + f.sep + 'Größe ñ.bin';
  await f.write(p, { size: big.length, mtime: 1.6e12 }, (async function* () { for (let i = 0; i < big.length; i += 262144) yield big.subarray(i, i + 262144); })());
  const parts = []; await f.read(p, (b) => { parts.push(b); }); assert(Buffer.concat(parts).equals(big)); console.log('ok Datei hin und zurück identisch');
  await f.write(sub + f.sep + 'leer', { size: 0 }, []);
  await assert.rejects(f.write(p, { size: 99 }, [Buffer.from('kurz')]), /unvollständig/);
  assert.equal((await f.stat(p)).size, big.length); console.log('ok Abbruch lässt alte Datei unversehrt');
  assert.deepEqual((await f.list(sub)).map((e) => e.name).sort(), ['Größe ñ.bin', 'leer']);
  await assert.rejects(f.rename(p, sub + f.sep + 'leer'), /Existiert/);
  await assert.rejects(f.read(dir + f.sep + 'fehlt', () => {}), /Nicht gefunden/); assert.equal(await f.stat(dir + f.sep + 'fehlt'), null);
  await f.remove(p); assert.equal(await f.stat(p), null); console.log('ok Dateiverwaltung'); f.close();
  for (let i = 0; i < 5; i++) await A.open({ ...T, password: 'x' }, 'test').catch(() => {});
  await assert.rejects(A.open(T, 'test'), (e) => e.code === 'blocked'); console.log('ok Sperre nach Fehlversuchen'); process.exit(0);
})().catch((e) => { console.error('FEHLER', e); process.exit(1); });
