const assert = require('assert'); const { safeName } = require('../src/transfer');
assert.equal(safeName('../../x'), '.._.._x'); assert.equal(safeName('..'), '_'); assert.equal(safeName('CON.txt'), '_CON.txt'); assert.equal(safeName('a:b?.txt '), 'a_b_.txt'); assert.equal(safeName('Rechnung März.pdf'), 'Rechnung März.pdf'); console.log('ok Dateinamen');
