'use strict';
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const { app, safeStorage } = require('electron'); const P = require('./profiles');

const file = () => path.join(app.getPath('userData'), 'remotelink.json');
let data = null;
const DEFAULTS = { settings: { theme: 'dark', serverPort: 5980, updates: '' }, connections: [], hostKeys: {} };

function load() {
  if (data) return data;
  for (const f of [file(), file() + '.bak']) {
    try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); data = { ...DEFAULTS, ...d, settings: { ...DEFAULTS.settings, ...d.settings } }; for (const c of data.connections) P.migrate(c); return data; } catch { /* nächste Quelle */ }
  }
  data = structuredClone(DEFAULTS); return data;
}
function save() {
  const f = file(); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.neu', JSON.stringify(data, null, 2), { mode: 0o600 });
  try { fs.copyFileSync(f, f + '.bak'); } catch { /* erste Speicherung */ }
  fs.renameSync(f + '.neu', f);
}
const canEncrypt = () => { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } };
const enc = (s) => (s && canEncrypt() ? safeStorage.encryptString(s).toString('base64') : '');
const dec = (s) => { try { return s ? safeStorage.decryptString(Buffer.from(s, 'base64')) : ''; } catch { return ''; } };

// Passwörter verlassen den Hauptprozess nie in Richtung Oberfläche.
const view = (c) => { const { pw, pwNext, ...r } = c; return { ...r, hasPassword: !!pw }; };
module.exports = {
  canEncrypt,
  settings: () => load().settings,
  setSettings(p) { Object.assign(load().settings, p); save(); },
  secret: (k) => dec((load().secrets || {})[k]),
  setSecret(k, v) { const d = load(); d.secrets = { ...d.secrets, [k]: enc(v) }; save(); },
  list: () => load().connections.map(view),
  get: (id) => load().connections.find((c) => c.id === id),
  password: (id) => { const c = load().connections.find((x) => x.id === id); return c ? dec(c.pw) : ''; },
  put(c) {
    const d = load(); const { password, hasPassword, ...rest } = c;
    const old = d.connections.find((x) => x.id === c.id);
    const n = { ...old, ...rest, id: c.id || crypto.randomUUID() };
    if (password !== undefined) { n.pw = enc(password); delete n.pwNext; }
    if (old && (n.host !== old.host || (n.port || '') !== (old.port || '') || n.type !== old.type)) n.fp = ''; // anderes Gerät eingetragen
    if (old) { if (!('pwNext' in n)) delete old.pwNext; Object.assign(old, n); } else d.connections.push(n);
    save(); return view(n);
  },
  // Neues Passwort, das der andere PC vielleicht schon übernommen hat
  next: (id) => { const c = load().connections.find((x) => x.id === id); return c ? dec(c.pwNext) : ''; },
  setNext(id, v) { const c = load().connections.find((x) => x.id === id); if (c) { c.pwNext = enc(v); save(); } },
  patch(id, p) { const c = load().connections.find((x) => x.id === id); if (c) { Object.assign(c, p); save(); } },
  remove(id) { const d = load(); d.connections = d.connections.filter((c) => c.id !== id); save(); },
  hostKey: (h) => load().hostKeys[h],
  setHostKey(h, k) { load().hostKeys[h] = k; save(); },
};
