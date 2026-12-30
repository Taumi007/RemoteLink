import assert from 'assert'; import { mapKey, charKeysym } from '../ui/keymap.js';
const wm = { clientMac: false, targetMac: true, ctrlCmd: true, swapCmd: false };
assert.equal(mapKey(0xffe3, 'ControlLeft', wm), 0xffe9); assert.equal(mapKey(0xffeb, 'MetaLeft', wm), 0xffe3); assert.equal(mapKey(0xffe9, 'AltLeft', wm), 0xffe7);
assert.equal(mapKey(0xfe03, 'AltRight', wm), 0); assert.equal(mapKey(0x40, 'KeyQ', wm), 0x40);
const mw = { clientMac: true, targetMac: false, ctrlCmd: true, swapCmd: false };
assert.equal(mapKey(0xffe9, 'MetaLeft', mw), 0xffe3); assert.equal(mapKey(0xff7e, 'AltLeft', mw), 0);
const ww = { clientMac: false, targetMac: false, ctrlCmd: false };
for (const [k, c] of [[0xffe3, 'ControlLeft'], [0xffe9, 'AltLeft'], [0xffeb, 'MetaLeft'], [0xfe03, 'AltRight'], [0xf6, 'KeyO']]) assert.equal(mapKey(k, c, ww), k);
assert.equal(charKeysym('€'), 0x010020ac); assert.equal(charKeysym('ä'), 0xe4); assert.equal(charKeysym('\n'), 0xff0d); console.log('ok Tastenzuordnung');
