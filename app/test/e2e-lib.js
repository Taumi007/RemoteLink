exports.electron = require('path').join(__dirname, '../node_modules/electron/dist/electron' + (process.platform === 'win32' ? '.exe' : ''));
const { _electron } = require(process.env.PW || 'playwright'); const fs = require('fs'); const os = require('os'); const path = require('path');
exports.launch = async (conns, extra = {}) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'remotelink-e2e-'));
  fs.writeFileSync(path.join(data, 'remotelink.json'), JSON.stringify({ connections: conns, settings: { serverPort: Number(process.env.SRVPORT) || 5980 } }));
  const app = await _electron.launch({ colorScheme: null, executablePath: exports.electron, args: ['--no-sandbox', ...(extra.args || []), '--password-store=basic', process.env.APP || path.join(__dirname, '..')], env: { ...process.env, REMOTELINK_DATA: data, ...(extra.env || {}) } });
  app.process().stderr.on('data', (d) => { if (/Error|error:/.test(d) && !/dbus|gpu|vaapi|gl_|viz/i.test(d)) console.log('[main]', String(d).slice(0, 300)); });
  app.context().setDefaultTimeout(10000); const home = await app.firstWindow(); home.on('pageerror', (e) => console.log('[home]', e.message)); await home.waitForSelector('#list > *');
  return { app, home, data, open: async (id, pw) => { const p = app.waitForEvent('window'); await home.evaluate(([i, w]) => window.api.call('connect', i, w), [id, pw]); const w = await p; w.on('pageerror', (e) => console.log('[sess]', e.message)); w.on('console', (m) => { if (m.type() === 'error') console.log('[sess]', m.text()); }); await w.waitForFunction(() => document.querySelector('#over').hidden, null, { timeout: 20000 }); return w; } };
};
exports.until = async (f, what, ms = 8000) => { const t = Date.now(); for (;;) { const r = await f(); if (r) return r; if (Date.now() - t > ms) throw new Error(`Zeit abgelaufen: ${what}`); await new Promise((x) => setTimeout(x, 100)); } };
