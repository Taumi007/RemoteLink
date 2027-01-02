'use strict';
// Verbindung zum eigenen Server: TLS + gegenseitiger Passwort-Nachweis.
const tls = require('tls');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const DEFAULT_PORT = 5980;
const SCRYPT = { N: 16384, r: 8, p: 1 };

class RemoteError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const deriveKey = (password, salt) => new Promise((res, rej) =>
  crypto.scrypt(password, salt, 32, SCRYPT, (e, k) => (e ? rej(e) : res(k))));

function proof(key, who, type, nonce, cnonce, fp) {
  return crypto.createHmac('sha256', key).update(`${who}|${type}|`).update(nonce).update(cnonce).update(fp).digest();
}

// Liest Rahmen (4 Byte Länge + Daten) mit Rückstau.
class Framed {
  constructor(sock) {
    this.sock = sock; this.chunks = []; this.len = 0; this.waiter = null; this.err = null;
    this.onData = (d) => {
      this.chunks.push(d); this.len += d.length;
      if (this.len > 4 << 20 && !(this.waiter && this.waiter.n > this.len)) sock.pause();
      this._kick();
    };
    this.onEnd = () => this._fail(new RemoteError('closed', 'Die Verbindung wurde getrennt.'));
    this.onErr = (e) => this._fail(e);
    sock.on('data', this.onData); sock.on('close', this.onEnd); sock.on('error', this.onErr);
  }
  _fail(e) { this.err = this.err || e; this._kick(); }
  _kick() {
    const w = this.waiter;
    if (!w) return;
    if (this.len >= w.n) { this.waiter = null; w.res(this._take(w.n)); } else if (this.err) { this.waiter = null; w.rej(this.err); } else if (this.sock.isPaused()) this.sock.resume();
  }
  _take(n) {
    const out = Buffer.allocUnsafe(n); let o = 0;
    while (o < n) {
      const c = this.chunks[0]; const k = Math.min(c.length, n - o);
      c.copy(out, o, 0, k); o += k;
      if (k === c.length) this.chunks.shift(); else this.chunks[0] = c.subarray(k);
    }
    this.len -= n;
    if (this.sock.isPaused() && this.len < 1 << 20) this.sock.resume();
    return out;
  }
  read(n) { return new Promise((res, rej) => { this.waiter = { n, res, rej }; this._kick(); }); }
  async frame(max = 16 << 20) {
    const n = (await this.read(4)).readUInt32BE(0);
    if (n === 0xffffffff) throw Object.assign(new RemoteError('remote', 'Lesefehler'), { mark: true });
    if (n > max) throw new RemoteError('protocol', 'Unerwartete Antwort der Gegenstelle.');
    return n ? this.read(n) : Buffer.alloc(0);
  }
  async json(max) {
    try { return JSON.parse((await this.frame(max)).toString('utf8')); } catch (e) {
      if (e instanceof SyntaxError) throw new RemoteError('protocol', 'Unerwartete Antwort der Gegenstelle.');
      throw e;
    }
  }
  // gibt true zurück, wenn der Sendepuffer noch Platz hat
  write(b) {
    const h = Buffer.allocUnsafe(4); h.writeUInt32BE(b.length, 0);
    this.sock.write(h); return b.length ? this.sock.write(b) : true;
  }
  writeJSON(o) { return this.write(Buffer.from(JSON.stringify(o), 'utf8')); }
  // Socket roh weitergeben (für den Bildschirmkanal)
  release() {
    this.sock.off('data', this.onData); this.sock.off('close', this.onEnd); this.sock.off('error', this.onErr);
    this.sock.pause();
    if (this.len) this.sock.unshift(Buffer.concat(this.chunks));
    return this.sock;
  }
}

// fp: gemerkter Schlüssel des Servers. Weist er sich anders aus, geht nichts vom Passwort hinaus.
async function open({ host, port, password, token, fp: known }, type, extra = {}, timeout = 10000) {
  const sock = tls.connect({ host, port: port || DEFAULT_PORT, rejectUnauthorized: false, minVersion: 'TLSv1.3', autoSelectFamily: true });
  sock.setNoDelay(true); sock.setKeepAlive(true, 15000);
  const f = new Framed(sock);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; sock.destroy(); }, timeout);
  try {
    await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); sock.once('close', () => rej(new RemoteError('closed', 'Die Verbindung wurde getrennt.'))); });
    const hello = await f.json(64 << 10);
    if (hello.app !== 'remotelink' || hello.v !== 1) throw new RemoteError('protocol', 'Dort läuft kein RemoteLink-Server.');
    const fp = crypto.createHash('sha256').update(sock.getPeerX509Certificate().raw).digest();
    if (known && known !== fp.toString('base64')) throw new RemoteError('key', 'Der PC weist sich anders aus als bisher.');
    const nonce = Buffer.from(hello.nonce, 'base64');
    const cnonce = crypto.randomBytes(32);
    const key = token ? token.key : await deriveKey(password || '', Buffer.from(hello.salt, 'base64'));
    f.writeJSON({ type, cnonce: cnonce.toString('base64'), proof: proof(key, 'client', type, nonce, cnonce, fp).toString('base64'), ...(token ? { sid: token.sid } : {}), name: require('os').hostname(), cv: 2, ...extra });
    const r = await f.json(1 << 20);
    if (!r.ok) {
      if (r.error === 'auth') throw new RemoteError('auth', 'Das Passwort ist falsch.');
      if (r.error === 'session') throw new RemoteError('session', 'Die Erlaubnis für diese Sitzung ist abgelaufen.');
      if (r.error === 'ended') throw Object.assign(new RemoteError('ended', Number(r.wait) > 60 ? `Der andere PC lässt dieses Gerät für etwa ${Math.ceil(r.wait / 60)} Minuten nicht mehr herein.` : 'Die Sitzung wurde am anderen PC beendet.'), { wait: Number(r.wait) });
      if (r.error === 'blocked') throw new RemoteError('blocked', `Zu viele falsche Versuche. Bitte ${Number(r.wait)} Sekunden warten.`);
      throw new RemoteError('remote', String(r.error));
    }
    // Auch der Server muss das Passwort kennen – sonst sitzt jemand dazwischen.
    const want = proof(key, 'server', type, nonce, cnonce, fp);
    const got = Buffer.from(String(r.proof), 'base64');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new RemoteError('mitm', 'Die Gegenstelle konnte sich nicht ausweisen. Verbindung abgebrochen.');
    return { f, sock, info: { ...r, name: hello.name, version: hello.version, salt: hello.salt, mini: !!hello.mini, fp: r.fixed ? fp.toString('base64') : '' } };
  } catch (e) {
    sock.destroy();
    if (timedOut) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    throw e;
  } finally { clearTimeout(timer); }
}

const ASK = { noask: 'Dieser PC lässt keine Anfragen ohne Passwort zu. Dort unter „Dieser PC“ einschalten.', denied: 'Die Anfrage wurde am anderen PC abgelehnt oder nicht beantwortet.', busy: 'Dort ist gerade eine andere Anfrage offen, oder du wurdest eben abgelehnt. Bitte in einer Minute noch einmal versuchen.' };
// Sitzung ohne Passwort: Am anderen PC muss jemand zustimmen. onCode liefert die Zahl zum Vergleichen.
async function askSession({ host, port }, name, onCode, onSock) {
  const sock = tls.connect({ host, port: port || DEFAULT_PORT, rejectUnauthorized: false, minVersion: 'TLSv1.3', autoSelectFamily: true }); if (onSock) onSock(sock); const f = new Framed(sock); let slow = false; let timer = setTimeout(() => { slow = true; sock.destroy(); }, 10000);
  const check = (r) => { if (!r.ok) throw new RemoteError(ASK[r.error] ? r.error : 'remote', ASK[r.error] || String(r.error)); return r; };
  try {
    await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); sock.once('close', () => rej(new RemoteError('closed', 'Die Verbindung wurde getrennt.'))); });
    const hello = await f.json(64 << 10); if (hello.app !== 'remotelink') throw new RemoteError('protocol', 'Dort läuft kein RemoteLink-Server.'); if (!hello.ask) throw new RemoteError('noask', ASK.noask);
    const fp = crypto.createHash('sha256').update(sock.getPeerX509Certificate().raw).digest(); f.writeJSON({ type: 'ask', name, cv: 2 });
    const commit = Buffer.from(check(await f.json(64 << 10)).commit, 'base64'); const cnonce = crypto.randomBytes(32); f.writeJSON({ cnonce: cnonce.toString('base64') }); const snonce = Buffer.from((await f.json(64 << 10)).snonce, 'base64');
    if (!crypto.createHash('sha256').update(snonce).digest().equals(commit)) throw new RemoteError('mitm', 'Die Gegenstelle konnte sich nicht ausweisen. Verbindung abgebrochen.');
    const n = String(crypto.createHash('sha256').update('remotelink-code|').update(fp).update(cnonce).update(snonce).digest().readBigUInt64BE(0) % 1000000n).padStart(6, '0'); onCode(`${n.slice(0, 3)} ${n.slice(3)}`);
    clearTimeout(timer); timer = setTimeout(() => { slow = true; sock.destroy(); }, 95000);
    const r = check(await f.json(64 << 10)); return { sid: String(r.sid), key: Buffer.from(r.key, 'base64') };
  } catch (e) { if (slow) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); throw e; } finally { clearTimeout(timer); sock.destroy(); }
}

// Den anderen PC bitten, diesen hier zu steuern; dort muss jemand zustimmen
async function offer({ host, port }, name, own) {
  const sock = tls.connect({ host, port: port || DEFAULT_PORT, rejectUnauthorized: false, minVersion: 'TLSv1.3', autoSelectFamily: true }); const f = new Framed(sock); sock.setTimeout(65000, () => sock.destroy());
  try { await f.json(64 << 10); f.writeJSON({ type: 'offer', name, port: own }); const r = await f.json(64 << 10); if (!r.ok) throw new RemoteError(r.error, ASK[r.error] || String(r.error)); } finally { sock.destroy(); }
}

// Begrüßung lesen, ohne sich anzumelden (Version des eigenen Servers)
function peek(host, port) {
  return new Promise((res, rej) => {
    const sock = tls.connect({ host, port, rejectUnauthorized: false, minVersion: 'TLSv1.3' }); const f = new Framed(sock);
    sock.setTimeout(3000, () => sock.destroy()); f.json(64 << 10).then(res, rej).finally(() => sock.destroy());
  });
}

// Eigenen PC ansprechen, nur um Tickets für Fernseher zu holen (geht nur über 127.0.0.1)
async function openLocal(port, type = 'cast-local', extra = {}, wait = 10000) {
  const sock = tls.connect({ host: '127.0.0.1', port: port || DEFAULT_PORT, rejectUnauthorized: false, minVersion: 'TLSv1.3' }); const f = new Framed(sock); sock.setTimeout(wait, () => sock.destroy());
  try {
    const h = await f.json(64 << 10); if (h.app !== 'remotelink') throw new RemoteError('protocol', 'Dort läuft kein RemoteLink-Server.');
    f.writeJSON({ type, ...extra }); const info = await f.json(1 << 20); if (!info.ok) throw new RemoteError(info.error || 'protocol', info.error || 'zu alt'); return { f, sock, info };
  } catch (e) { sock.destroy(); throw e; }
}

class Control extends EventEmitter {
  static async connect(target) {
    const { f, sock, info } = await open(target, 'control');
    const c = new Control(); c.f = f; c.sock = sock; c.info = info; c.monitors = info.monitors || [];
    c._loop(); return c;
  }
  async _loop() {
    // Der Server meldet sich alle 10 s; bleibt er still, ist die Leitung tot.
    this.sock.setTimeout(35000, () => this.sock.destroy());
    try {
      for (;;) {
        const m = await this.f.json();
        if (m.ev === 'monitors') { this.monitors = m.monitors; this.emit('monitors', m.monitors); } else if (m.ev === 'clipboard') this.emit('clipboard', m.text); else if (m.ev === 'privacy') this.emit('privacy', !!m.on); else if (['password', 'pad-driver', 'display', 'vmon', 'vmon-driver', 'rights', 'ended', 'chat', 'call', 'rec', 'restart', 'shutdown'].includes(m.ev)) this.emit(m.ev, m); else if (m.ev === 'error') this.emit('notice', m.text);
      }
    } catch { this.sock.destroy(); this.emit('close'); }
  }
  send(o) { if (!this.sock.destroyed) this.f.writeJSON(o); }
  close() { this.sock.destroy(); }
}

// Dateikanal: ein Vorgang nach dem anderen
class Files {
  static async connect(target) {
    const { f, sock } = await open(target, 'files');
    const s = new Files(); s.f = f; s.sock = sock; s.q = Promise.resolve();
    const hello = await f.json();
    if (!hello.ok) { sock.destroy(); throw new RemoteError('remote', hello.error); }
    s.places = hello.places || []; s.sep = hello.sep;
    return s;
  }
  get closed() { return this.sock.destroyed; }
  _run(fn) { const p = this.q.then(fn); this.q = p.catch(() => {}); return p; }
  async _call(o) { this.f.writeJSON(o); const r = await this.f.json(); if (!r.ok) throw new RemoteError('remote', r.error); return r; }
  _op(o) { return this._run(async () => (await this._call(o)).result); }
  list(path) { return this._op({ op: 'list', path }); }
  async stat(path) { try { return await this._op({ op: 'stat', path }); } catch (e) { if (/Nicht gefunden/.test(e.message)) return null; throw e; } }
  mkdir(path) { return this._op({ op: 'mkdir', path }); }
  rename(path, to) { return this._op({ op: 'rename', path, to }); }
  remove(path) { return this._op({ op: 'delete', path }); }
  read(path, sink) {
    return this._run(async () => {
      const r = await this._call({ op: 'read', path });
      try {
        for (;;) { const b = await this.f.frame(); if (!b.length) break; await sink(b); }
      } catch (e) {
        if (e.mark) throw new RemoteError('remote', (await this.f.json()).error);
        this.sock.destroy(); // mitten im Datenstrom: Kanal nicht weiterverwenden
        throw e;
      }
      return r;
    });
  }
  write(path, { size, mtime }, source) {
    return this._run(async () => {
      await this._call({ op: 'write', path, size, mtime: Math.round(mtime || 0) });
      try {
        for await (const b of source) {
          if (this.sock.destroyed) throw new RemoteError('closed', 'Die Verbindung wurde getrennt.');
          if (b.length && !this.f.write(b)) {
            await new Promise((res) => { const d = () => { this.sock.off('drain', d); this.sock.off('close', d); res(); }; this.sock.on('drain', d); this.sock.on('close', d); });
          }
        }
      } catch (e) { this.sock.destroy(); throw e; }
      this.f.write(Buffer.alloc(0));
      const r = await this.f.json(); if (!r.ok) throw new RemoteError('remote', r.error);
    });
  }
  close() { this.sock.destroy(); }
}

module.exports = { open, askSession, offer, openLocal, peek, Control, Files, RemoteError, deriveKey, DEFAULT_PORT };
