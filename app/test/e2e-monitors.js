// Mehrere Monitore, zweites Fenster und Wiederverbinden gegen die Linux-Attrappe: node test/e2e-monitors.js <port> <attrappe> <config> <ablage>
const { launch, until } = require('./e2e-lib'); const assert = require('assert'); const { spawn } = require('child_process'); const path = require('path');
const [,, port, bin, cfg, out] = process.argv; const srv = () => spawn(bin, [cfg], { stdio: 'ignore' });
(async () => {
  let p = srv(); process.on('exit', () => p.kill()); await new Promise((r) => setTimeout(r, 500));
  const t = await launch([{ id: 'f', type: 'windows', name: 'Zwei Monitore', host: '127.0.0.1', port: +port }]); const w = await t.open('f', 'geheim');
  const dim = (x) => x.evaluate(() => { const c = document.querySelector('#screen canvas'); return `${c.width}x${c.height}`; }); assert.equal(await dim(w), '1280x720');
  await until(() => w.evaluate(() => document.querySelector('#mon').options.length === 3), 'Liste'); await w.selectOption('#mon', 'B'); await until(async () => (await dim(w)) === '800x600', 'Monitor 2'); await w.selectOption('#mon', '*'); await until(async () => (await dim(w)) === '2080x720', 'Alle'); await w.waitForTimeout(500); await w.screenshot({ path: path.join(out, 'mon-alle.png') });
  await w.selectOption('#mon', 'A'); await until(async () => (await dim(w)) === '1280x720', 'Monitor 1'); console.log('ok Monitorwechsel');
  const nw = t.app.waitForEvent('window'); await w.click('#neww'); const w2 = await nw; await until(() => w2.evaluate(() => document.querySelector('#over')?.hidden), 'Fenster 2'); await until(async () => (await dim(w2)) === '800x600', 'Fenster 2 zeigt Monitor 2'); assert.equal(await dim(w), '1280x720'); console.log('ok zweites Fenster');
  const fps = await w.evaluate(async () => { const c = document.querySelector('#screen canvas').getContext('2d'); let last = -1; let n = 0; const t0 = performance.now(); while (performance.now() - t0 < 2000) { await new Promise(requestAnimationFrame); const d = c.getImageData(0, 10, 1280, 1).data; let x = 0; while (x < 1280 && d[4 * x + 1] > 128) x++; if (x !== last) { n++; last = x; } } return n / 2; }); console.log('Bilder/s', fps);
  p.kill(); await until(() => w.evaluate(() => !document.querySelector('#over').hidden), 'Abbruch erkannt'); await w.screenshot({ path: path.join(out, 'getrennt.png') }); p = srv(); await until(() => w.evaluate(() => document.querySelector('#over').hidden), 'neu verbunden', 15000); console.log('ok automatisch wieder verbunden'); process.exit(0);
})().catch((e) => { console.error('FEHLER', e.message.slice(0, 600)); process.exit(1); });
