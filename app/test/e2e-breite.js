// Hauptfenster: auch ganz schmal und mit breiterer Schrift ragt nichts hinaus: node test/e2e-breite.js <port> <Ordner>
const [,, port, out] = process.argv; process.env.SRVPORT = port; const { launch } = require('./e2e-lib'); const fs = require('fs'); const path = require('path'); const assert = require('assert');
(async () => {
  fs.mkdirSync(out, { recursive: true }); const { home, app } = await launch([{ id: 'w', type: 'windows', name: 'Büro', host: '127.0.0.1', port: +port }]); await home.waitForTimeout(600); const tabs = await home.evaluate(() => [...document.querySelectorAll('[data-tab]')].map((x) => x.dataset.tab));
  for (const [width, space] of [[980, 0], [720, 0], [980, 1.2], [720, 1.2]]) {
    await app.evaluate(({ BrowserWindow }, v) => BrowserWindow.getAllWindows()[0].setContentSize(v, 640), width); await home.evaluate((s) => { document.body.style.letterSpacing = `${s}px`; }, space); await home.waitForTimeout(250);
    for (const t of tabs) {
      await home.click(`[data-tab=${t}]`); await home.evaluate(() => document.querySelectorAll('main details').forEach((d) => { d.open = true; })); await home.waitForTimeout(120); await home.screenshot({ path: path.join(out, `${t}-${width}-${space}.png`) });
      const bad = await home.evaluate(() => { const m = document.querySelector('main'); const r = m.getBoundingClientRect().right; return [m.scrollWidth - m.clientWidth, ...[...m.querySelectorAll('*')].filter((e) => e.offsetParent && e.getBoundingClientRect().right > r - 20).slice(0, 4).map((e) => `${e.tagName}.${e.className} ${e.textContent.slice(0, 50)}`)]; }); assert(bad[0] <= 0 && bad.length === 1, `${t} ${width} ${space}: ${JSON.stringify(bad)}`);
    }
  }
  console.log('ok nichts ragt hinaus'); process.exit(0);
})().catch((e) => { console.error('FEHLER', e.message.slice(0, 600)); process.exit(1); });
