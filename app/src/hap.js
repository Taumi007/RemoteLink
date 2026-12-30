'use strict';
// Kopplung und Verschlüsselung für AirPlay 2 (HomeKit-Verfahren): SRP-6a mit PIN, Ed25519, X25519, ChaCha20-Poly1305
const crypto = require('crypto'); const { chacha20poly1305 } = require('@noble/ciphers/chacha.js');
const N = BigInt(`0x${'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7EDEE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3BE39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA051015728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200CBBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF'}`); const G = 5n;
const H = (...b) => crypto.createHash('sha512').update(Buffer.concat(b)).digest();
const num = (b) => BigInt(`0x${b.toString('hex') || '0'}`); const bytes = (n) => { const s = n.toString(16); return Buffer.from(s.length % 2 ? `0${s}` : s, 'hex'); }; const pad = (b) => Buffer.concat([Buffer.alloc(384 - b.length), b]);
function pow(b, e, m) { let r = 1n; b %= m; for (; e > 0n; e >>= 1n) { if (e & 1n) r = r * b % m; b = b * b % m; } return r; }
const hkdf = (key, salt, info) => Buffer.from(crypto.hkdfSync('sha512', key, salt, info, 32));

const nonce = (x) => { const b = Buffer.alloc(12); if (typeof x === 'string') b.write(x, 4); else b.writeBigUInt64LE(BigInt(x), 4); return b; };
const seal = (key, n, data, aad) => Buffer.from(chacha20poly1305(key, nonce(n), aad).encrypt(data));
const unseal = (key, n, data, aad) => Buffer.from(chacha20poly1305(key, nonce(n), aad).decrypt(data));

// TLV8: Typ, Länge, Wert; über 255 Bytes in mehreren Stücken
const T = { method: 0, id: 1, salt: 2, pub: 3, proof: 4, enc: 5, state: 6, error: 7, retry: 8, sig: 10, flags: 19 };
function tlv(o) { const l = []; for (const [k, v] of Object.entries(o)) { const b = Buffer.isBuffer(v) ? v : Buffer.from([v]); for (let i = 0; i < b.length || i === 0; i += 255) { const p = b.subarray(i, i + 255); l.push(Buffer.from([T[k], p.length]), p); } } return Buffer.concat(l); }
function untlv(b) { const r = {}; let last = -1; for (let i = 0; i + 2 <= b.length;) { const t = b[i]; const n = b[i + 1]; const k = Object.keys(T).find((x) => T[x] === t) || t; const v = b.subarray(i + 2, i + 2 + n); r[k] = t === last && r[k] ? Buffer.concat([r[k], v]) : v; last = n === 255 ? t : -1; i += 2 + n; } return r; }

const rawPub = (k) => k.export({ format: 'der', type: 'spki' }).subarray(-32); const pubKey = (raw, oid) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from(`302a300506032b65${oid}032100`, 'hex'), raw]), format: 'der', type: 'spki' });
const privKey = (raw) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw]), format: 'der', type: 'pkcs8' });
// Eigene Kennung dieses PCs gegenüber Fernsehern
function identity() { const k = crypto.generateKeyPairSync('ed25519'); return { id: crypto.randomUUID(), key: k.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex') }; }

const ERR = { 2: 'Die PIN stimmt nicht.', 3: 'Der Fernseher bremst nach zu vielen Versuchen. Bitte kurz warten.', 4: 'Der Fernseher hat schon zu viele Geräte gekoppelt.', 5: 'Zu viele Fehlversuche. Bitte den Fernseher aus- und einschalten.', 6: 'Der Fernseher lässt gerade keine Kopplung zu.', 7: 'Der Fernseher ist gerade mit einer anderen Kopplung beschäftigt.' };
function check(r, state) { if (r.error && r.error.length) { const e = new Error(ERR[r.error[0]] || `Kopplung abgelehnt (${r.error[0]}).`); e.code = r.error[0]; throw e; } if (r.state && r.state[0] !== state) throw new Error('Unerwartete Antwort bei der Kopplung.'); return r; }

// Erstes Mal: mit PIN dauerhaft koppeln. Ohne PIN ("transient") gilt die Kopplung nur für diese Verbindung.
// post(Pfad, Daten) schickt eine Nachricht und liefert die Antwort
async function pairSetup(post, me, pin) {
  const transient = pin == null; const r2 = check(untlv(await post('/pair-setup', tlv({ method: 0, state: 1, ...(transient ? { flags: 0x10 } : {}) }))), 2); if (!r2.pub || !r2.salt) throw new Error('Unerwartete Antwort bei der Kopplung.');
  return { async finish(code = '3939') {
    const B = num(r2.pub); if (B % N === 0n) throw new Error('Unerwartete Antwort bei der Kopplung.'); const a = num(crypto.randomBytes(32)); const A = pow(G, a, N); const Ab = bytes(A); const Bb = bytes(B);
    const k = num(H(bytes(N), pad(bytes(G)))); const u = num(H(pad(Ab), pad(Bb))); const x = num(H(r2.salt, H(Buffer.from(`Pair-Setup:${code}`))));
    const S = pow(((B - k * pow(G, x, N)) % N + N) % N, a + u * x, N); const K = H(bytes(S)); const hn = H(bytes(N)); const hg = H(bytes(G)); const M1 = H(Buffer.from(hn.map((v, i) => v ^ hg[i])), H(Buffer.from('Pair-Setup')), r2.salt, Ab, Bb, K);
    const r4 = check(untlv(await post('/pair-setup', tlv({ state: 3, pub: Ab, proof: M1 }))), 4); if (!r4.proof || !r4.proof.equals(H(Ab, M1, K))) throw new Error('Der Fernseher konnte sich nicht ausweisen.');
    if (transient) return { secret: K };
    const key = privKey(Buffer.from(me.key, 'hex')); const pub = rawPub(crypto.createPublicKey(key)); const id = Buffer.from(me.id); const sig = crypto.sign(null, Buffer.concat([hkdf(K, 'Pair-Setup-Controller-Sign-Salt', 'Pair-Setup-Controller-Sign-Info'), id, pub]), key);
    const ek = hkdf(K, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info'); const r6 = check(untlv(await post('/pair-setup', tlv({ state: 5, enc: seal(ek, 'PS-Msg05', tlv({ id, pub, sig })) }))), 6);
    const d = untlv(unseal(ek, 'PS-Msg06', r6.enc)); const ok = crypto.verify(null, Buffer.concat([hkdf(K, 'Pair-Setup-Accessory-Sign-Salt', 'Pair-Setup-Accessory-Sign-Info'), d.id, d.pub]), pubKey(d.pub, '70'), d.sig); if (!ok) throw new Error('Der Fernseher konnte sich nicht ausweisen.');
    return { peer: { id: d.id.toString('hex'), pub: d.pub.toString('hex') } };
  } };
}
// Jede weitere Verbindung: beide Seiten weisen sich mit den gespeicherten Schlüsseln aus
async function pairVerify(post, me, peer) {
  const e = crypto.generateKeyPairSync('x25519'); const mine = rawPub(e.publicKey); const r2 = check(untlv(await post('/pair-verify', tlv({ state: 1, pub: mine }))), 2);
  const secret = crypto.diffieHellman({ privateKey: e.privateKey, publicKey: pubKey(r2.pub, '6e') }); const ek = hkdf(secret, 'Pair-Verify-Encrypt-Salt', 'Pair-Verify-Encrypt-Info'); const d = untlv(unseal(ek, 'PV-Msg02', r2.enc));
  if (d.id.toString('hex') !== peer.id || !crypto.verify(null, Buffer.concat([r2.pub, d.id, mine]), pubKey(Buffer.from(peer.pub, 'hex'), '70'), d.sig)) throw new Error('Unter dieser Adresse antwortet ein anderer Fernseher als bei der Kopplung.');
  const id = Buffer.from(me.id); const sig = crypto.sign(null, Buffer.concat([mine, id, r2.pub]), privKey(Buffer.from(me.key, 'hex'))); check(untlv(await post('/pair-verify', tlv({ state: 3, enc: seal(ek, 'PV-Msg03', tlv({ id, sig })) }))), 4); return { secret };
}

// Verschlüsselte Verbindung: Stücke bis 1024 Bytes mit Länge davor
class Cipher {
  constructor(write, read) { this.w = write; this.r = read; this.nw = 0; this.nr = 0; this.buf = Buffer.alloc(0); }
  seal(d) { const l = []; for (let i = 0; i < d.length; i += 1024) { const p = d.subarray(i, i + 1024); const h = Buffer.alloc(2); h.writeUInt16LE(p.length); l.push(h, seal(this.w, this.nw++, p, h)); } return Buffer.concat(l); }
  open(d) { this.buf = Buffer.concat([this.buf, d]); const l = []; while (this.buf.length >= 2) { const n = this.buf.readUInt16LE(0); if (this.buf.length < n + 18) break; l.push(unseal(this.r, this.nr++, this.buf.subarray(2, n + 18), this.buf.subarray(0, 2))); this.buf = this.buf.subarray(n + 18); } return Buffer.concat(l); }
}
module.exports = { identity, pairSetup, pairVerify, Cipher, hkdf, seal, unseal, tlv, untlv };
