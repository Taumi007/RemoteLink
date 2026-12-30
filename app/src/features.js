'use strict';
// Abwählbare Funktionen. Das Setup legt seine Auswahl als setup.ini ab; später gelten die Einstellungen.
const { app } = require('electron'); const fs = require('fs'); const path = require('path'); const store = require('./store');
const ALL = ['share', 'files', 'tv', 'sonos', 'tray'];
function parse(t) { const o = {}; for (const l of String(t).split(/\r?\n/)) { const m = /^(\w+)=([01])$/.exec(l.trim()); if (m) o[m[1]] = m[2] === '1'; } return o; }
const get = () => Object.fromEntries(ALL.map((k) => [k, (store.settings().features || {})[k] !== false]));
const set = (p) => { const f = get(); for (const k of ALL) if (typeof p[k] === 'boolean') f[k] = p[k]; store.setSettings({ features: f }); remember(); return f; };
// Merkzettel für das Setup, damit es beim erneuten Ausführen die jetzige Auswahl vorschlägt
function remember() { const l = { ...get(), autostart: !!store.settings().autostart }; try { fs.writeFileSync(path.join(app.getPath('userData'), 'funktionen.ini'), `[setup]\r\n${Object.entries(l).map(([k, v]) => `${k}=${v ? 1 : 0}`).join('\r\n')}\r\n`); } catch { /* nur ein Vorschlag */ } }
function fromSetup() {
  const f = path.join(app.getPath('userData'), 'setup.ini'); let o; try { o = parse(fs.readFileSync(f, 'latin1')); } catch { return null; }
  fs.rmSync(f, { force: true }); set(o); return o;
}
module.exports = { remember, get, set, fromSetup, parse, on: (k) => get()[k] };
