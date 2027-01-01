const assert = require('assert'); const { safeName } = require('../src/transfer');
assert.equal(safeName('../../x'), '.._.._x'); assert.equal(safeName('..'), '_'); assert.equal(safeName('CON.txt'), '_CON.txt'); assert.equal(safeName('a:b?.txt '), 'a_b_.txt'); assert.equal(safeName('Rechnung März.pdf'), 'Rechnung März.pdf'); console.log('ok Dateinamen');
import('../ui/pcm.js').then(({ Pcm }) => {
  const a = require('assert'); const p = new Pcm(1000, 0.04, 0.12); const f = (n, v) => new Float32Array(n).fill(v);
  a.equal(p.take(20)[0], 0); p.push(f(30, 1), f(30, 2)); a.equal(p.take(20)[0], 0, 'erst Vorlauf sammeln'); p.push(f(30, 1), f(30, 2)); const o = p.take(20); a.equal(o[0], 1); a.equal(o[20], 2); a.equal(p.n, 40);
  p.take(20); p.take(10); const l = p.take(20); a.equal(l[9], 1); a.equal(l[10], 0, 'Lücke wird Stille'); for (let i = 0; i < 50; i++) p.push(f(20, 1), f(20, 1)); a(p.n <= 140, 'Rückstau wird abgebaut'); console.log('ok Tonpuffer');
});
{ const { parse } = require('../src/macswap'); const A = require('assert'); const t = (l) => `{\n    AppleX = 1;\n    "com.apple.keyboard.modifiermapping.1133-0-0" =     (\n${l.map(([s, d]) => `                {\n            HIDKeyboardModifierMappingDst = ${0x700000000 + d};\n            HIDKeyboardModifierMappingSrc = ${0x700000000 + s};\n        }`).join(',\n')}\n    );\n}\n`;
  A.equal(parse(t([[0xe0, 0xe3], [0xe3, 0xe0], [0xe4, 0xe7], [0xe7, 0xe4]])), true); A.equal(parse(t([[0x39, 0xe0]])), false); A.equal(parse(t([[0xe2, 0xe3], [0xe3, 0xe2]])), false); A.equal(parse('{}'), false); console.log('ok getauschte Tasten am Mac erkannt'); }

{ const { pick } = require('../src/releases'); const a = [{ name: 'signiert.txt' }]; const assert = require('assert');
  assert.equal(pick([{ tag_name: 'v1.13.0', assets: [] }, { tag_name: 'v1.9.0', assets: a }, { tag_name: 'v1.12.0', prerelease: true, assets: a }, { tag_name: 'mac-teil-1', draft: true, assets: a }]).tag_name, 'v1.12.0'); assert.equal(pick({}), null); console.log('ok Auswahl der Beta'); }
