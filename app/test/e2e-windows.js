// Gegen den echten Windows-Server (hier unter Wine) mit offenem Notepad: node test/e2e-windows.js <port> <zielordner> <ablage>
const { launch, until } = require('./e2e-lib'); const assert = require('assert'); const fs = require('fs'); const path = require('path');
const [,, port, remote, out, password = 'geheim'] = process.argv;
(async () => {
  const t = await launch([{ id: 'w', type: 'windows', name: 'Büro-PC', host: '127.0.0.1', port: +port }]);
  assert(await t.home.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(22, 24, 28)'), 'Start ist dunkel'); await t.home.screenshot({ path: path.join(out, 'home.png') });
  await t.home.click('[data-tab=opts]'); await t.home.selectOption('#theme', 'light'); await until(() => t.home.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(245, 245, 243)'), 'hell'); await t.home.selectOption('#theme', 'dark'); await until(() => t.home.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(22, 24, 28)'), 'dunkel'); console.log('ok Dunkel/Hell');
  const clip = { get: () => t.app.evaluate(({ clipboard }) => clipboard.readText()), set: (x) => t.app.evaluate(({ clipboard }, y) => clipboard.writeText(y), x) };
  await clip.set('Start'); const w = await t.open('w', password); await w.waitForTimeout(1200); await w.screenshot({ path: path.join(out, 'win1.png') });
  const px = () => w.evaluate(() => { const c = document.querySelector('#screen canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 400) if (d[i] > 240) n++; return n; }); assert(await px() > 50, 'Notepad ist im Bild'); console.log('ok Bild');
  const box = await w.locator('#screen canvas').boundingBox(); await w.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3); await w.waitForTimeout(400);
  const text = 'Hallo Welt 123 äöüß ÄÖÜ @€[]{}\\|~ é';
  const key = (k) => w.evaluate((x) => { const c = document.activeElement; for (const type of ['keydown', 'keyup']) c.dispatchEvent(new KeyboardEvent(type, { key: x, code: { ' ': 'Space' }[x] || `T${x.codePointAt(0)}`, bubbles: true, cancelable: true })); }, k);
  await w.keyboard.press('Control+a'); await w.keyboard.press('Delete');
  for (const ch of text) await key(ch); await w.waitForTimeout(500);
  await w.keyboard.press('Control+a'); await w.waitForTimeout(200); await w.keyboard.press('Control+c');
  await until(async () => (await clip.get()) !== 'Start', 'Zwischenablage vom Ziel').catch(() => {}); await w.screenshot({ path: path.join(out, 'win2.png') }); assert.equal(await clip.get(), text); console.log('ok Tastatur mit Sonderzeichen; Zwischenablage Ziel → hier');
  const t2 = 'Von hier: Grüße €\nzweite Zeile'; await clip.set(t2); await w.waitForTimeout(1300); await w.keyboard.press('Control+a'); await w.keyboard.press('Control+v'); await w.waitForTimeout(600); await clip.set('leer'); await w.waitForTimeout(1300);
  await w.keyboard.press('Control+a'); await w.keyboard.press('Control+c'); await until(async () => (await clip.get()) === t2, 'Zwischenablage hin').catch(async () => assert.equal(await clip.get(), t2)); console.log('ok Zwischenablage hier → Ziel');
  const t3 = 'Eintippen: ß€@\nneu'; await clip.set(t3); await w.waitForTimeout(700); await w.keyboard.press('Control+a'); await w.click('#paste'); await w.waitForTimeout(1500); await w.keyboard.press('Control+a'); await clip.set('leer2'); await w.waitForTimeout(1300); await w.keyboard.press('Control+c'); await until(async () => (await clip.get()) === t3, 'x').catch(async () => assert.equal(await clip.get(), t3)); console.log('ok Eintippen');
  for (const s of ['1', 'fit']) { await w.selectOption('#scale', s); await w.waitForTimeout(150); const r = await w.evaluate(() => { const c = document.querySelector('#screen canvas'); return [c.getBoundingClientRect().width, c.width, devicePixelRatio]; }); if (s === '1') assert(Math.abs(r[0] - r[1] / r[2]) < 1.5); else assert(r[0] <= 1281); } console.log('ok Skalierung');
  // Dateien
  const src = path.join(out, 'Übung'); fs.mkdirSync(path.join(src, 'tief'), { recursive: true }); fs.writeFileSync(path.join(src, 'Speisekarte März.txt'), 'Pizza'); const big = require('crypto').randomBytes(5e6); fs.writeFileSync(path.join(src, 'tief', 'groß.bin'), big);
  await w.click('#fbtn'); await until(() => w.evaluate(() => document.querySelector('#places').options.length > 1), 'Orte'); await w.fill('#path', remote); await w.press('#path', 'Enter'); await until(() => w.evaluate((p) => !document.querySelector('.ent') && document.querySelector('#path').value === p, remote), 'Ordner');
  await w.evaluate(([d, f]) => window.api.call('upload', d, [f]), [remote, src]); await until(() => w.evaluate(() => /Fertig/.test(document.querySelector('.job')?.textContent)), 'Hochladen'); await until(() => w.locator('.ent').count(), 'Liste');
  const dl = path.join(out, 'dl'); fs.mkdirSync(dl); await t.app.evaluate(({ app }, d) => app.setPath('downloads', d), dl); await w.locator('.ent').first().click(); await w.click('#get'); await until(() => fs.existsSync(path.join(dl, 'Übung', 'tief', 'groß.bin')), 'Herunterladen');
  assert(fs.readFileSync(path.join(dl, 'Übung', 'tief', 'groß.bin')).equals(big)); assert.equal(fs.readFileSync(path.join(dl, 'Übung', 'Speisekarte März.txt'), 'utf8'), 'Pizza'); await w.waitForTimeout(400); await w.screenshot({ path: path.join(out, 'files.png') }); console.log('ok Ordner hin und zurück');
  // Vollbild
  await w.click('#fulls'); await until(() => w.evaluate(() => document.body.classList.contains('full')), 'Vollbild'); await w.waitForTimeout(600); await w.screenshot({ path: path.join(out, 'full.png') }); await w.evaluate(() => document.exitFullscreen()); console.log('ok Vollbild');
  process.exit(0);
})().catch((e) => { console.error('FEHLER', e.message.slice(0, 700)); process.exit(1); });
