// Gerätesuche ohne Electron prüfen: node test/win-mdns.js
process.env.REMOTELINK_TEST_MDNS = '15353'; const Module = require('module'); const orig = Module._load; Module._load = (n, ...a) => (n === './store' ? { settings: () => ({}) } : orig(n, ...a));
const devices = require('../src/devices'); const { announce } = require('./cast/tv'); const assert = require('assert');
setTimeout(async () => { const l = await devices.list(); assert.equal(l.length, 1, JSON.stringify(l)); assert(l[0].name === 'Wohnzimmer' && l[0].port === 8009 && l[0].id === 'gc:abc123'); console.log('ok Gerätesuche'); process.exit(0); }, 500);
announce(15353, 'Wohnzimmer', 8009);
