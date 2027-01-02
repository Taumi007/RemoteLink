// Falsche Art der Verbindung: sagt die Meldung, was dort wirklich läuft?
const net = require('net'); const assert = require('node:assert'); const { why } = require('../src/net');
const srv = (f) => new Promise((r) => { const s = net.createServer(f); s.listen(0, '127.0.0.1', () => r(s)); });
const vnc = (types) => srv((c) => { c.on('error', () => {}); c.write('RFB 003.889\n'); c.once('data', () => c.write(Buffer.from([types.length, ...types]))); });
(async () => {
  const mac = await vnc([30, 33, 36, 35]); const linux = await vnc([2]); const no = await srv(() => {}); const shut = no.address().port; await new Promise((r) => no.close(r)); const e = Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); const h = '127.0.0.1'; const p = (s) => s.address().port;
  const a = await why(e, { type: 'windows', host: h, port: shut }, p(mac), shut); assert.equal(a.is, 'mac'); assert.match(a.hint, /Das ist ein Mac.*„Windows-PC“/); const b = await why(e, { type: 'mac', host: h, port: shut }, p(mac), shut); assert.match(b.hint, /„Port“ leeren/);
  const c = await why(e, { type: 'windows', host: h, port: shut }, p(linux), shut); assert.equal(c.is, undefined); assert.match(c.hint, /Ist es ein Mac/); assert.equal((await why({ code: 'key', message: 'm' }, { type: 'windows', host: h })).hint, 'm'); console.log('ok richtige Art'); mac.close(); linux.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
