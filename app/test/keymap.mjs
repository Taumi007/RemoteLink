import assert from 'assert'; import { mapKey, charKeysym } from '../ui/keymap.js';
const wm = { clientMac: false, targetMac: true, ctrlCmd: true, swapCmd: false };
assert.equal(mapKey(0xffe3, 'ControlLeft', wm), 0xffe9); assert.equal(mapKey(0xffeb, 'MetaLeft', wm), 0xffe3); assert.equal(mapKey(0xffe9, 'AltLeft', wm), 0xffe7);
assert.equal(mapKey(0xfe03, 'AltRight', wm), 0); assert.equal(mapKey(0x40, 'KeyQ', wm), 0x40);
const mw = { clientMac: true, targetMac: false, ctrlCmd: true, swapCmd: false };
assert.equal(mapKey(0xffe9, 'MetaLeft', mw), 0xffe3); assert.equal(mapKey(0xff7e, 'AltLeft', mw), 0);
const ww = { clientMac: false, targetMac: false, ctrlCmd: false };
for (const [k, c] of [[0xffe3, 'ControlLeft'], [0xffe9, 'AltLeft'], [0xffeb, 'MetaLeft'], [0xfe03, 'AltRight'], [0xf6, 'KeyO']]) assert.equal(mapKey(k, c, ww), k);
assert.equal(charKeysym('€'), 0x010020ac); assert.equal(charKeysym('ä'), 0xe4); assert.equal(charKeysym('\n'), 0xff0d); { const { scancode: c, Wheel } = await import('../ui/keymap.js'); const q = (await import('node:assert')).default.equal;
  q(c('KeyQ', 'q'), 0x10); q(c('Enter'), 0x1c); q(c('ControlLeft'), 0x1d); q(c('KeyA'), 0x1e); q(c('Quote'), 0x28); q(c('Backquote', '^'), 0x29); q(c('ShiftLeft'), 0x2a); q(c('Backslash'), 0x2b); q(c('KeyZ'), 0x2c); q(c('Slash'), 0x35); q(c('ShiftRight'), 0x36); q(c('AltLeft'), 0x38); q(c('CapsLock'), 0x3a); q(c('F10'), 0x44); q(c('NumpadAdd'), 0x4e); q(c('NumpadDecimal'), 0x53); q(c('F13'), 0x64); q(c('AltRight'), 0xe038); q(c('Fn'), 0);
  q(c('F13', 'F13', true), 0xe037); q(c('Help', 'Help', true), 0xe052); q(c('IntlBackslash', 'Dead', true), 0x29); q(c('Backquote', '<', true), 0x56); q(c('Backquote', '<', false), 0x29);
  q(c('ControlLeft', 'Control', true, true), 0xe05b); q(c('MetaLeft', 'Meta', true, true), 0x1d); q(c('MetaRight', 'Meta', true, true), 0xe01d); q(c('KeyC', 'c', true, true), 0x2e);
  const w = new Wheel(); q(String(w.add(0, 100)), '0,-120'); q(String(w.add(5, 0)), '0,0'); q(String(w.add(95, 0)), '120,0'); { const m = new Wheel(true); q(String(m.add(4.000244140625, 0)), '120,0'); q(String(m.add(0, -4.000244140625)), '0,120'); q(String(m.add(0, 120.00732421875)), '0,-360'); q(String(m.add(20, 0)), '0,0'); q(String(m.add(20, 0)), '120,0'); q(String(m.add(0, 30)), '0,-36'); } q(String(w.add(0, -1, 1)), '0,48'); }
console.log('ok Tastenzuordnung');
