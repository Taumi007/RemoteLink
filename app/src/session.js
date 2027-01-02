'use strict';
const { clock } = require('./clock'); const { linkSpeed } = require('./linkspeed');
const { clipboard, dialog } = require('electron'); const { randomUUID } = require('crypto');
const A = require('./link'); const net = require('./net'); const { Ssh } = require('./ssh'); const { Transfers } = require('./transfer'); const store = require('./store'); const follow = require('./follow'); const { newer } = require('./updater'); const { Duo } = require('./duo');

const norm = (t) => t.replace(/\r\n/g, '\n');

// Eine Sitzung = ein Zielgerät; mehrere Fenster (Monitore) teilen sie sich.
class Session {
  constructor(conn, password, onEnd, ask = false, token = null) {
    this.ask = ask; this.token = token; this.next = store.next(conn.id); this.privacy = { can: false, on: false };
    this.id = randomUUID(); this.conn = conn; this.password = password; this.onEnd = onEnd; this.windows = new Set(); this.fits = new Map(); this.chans = new Map(); this.monitors = []; this.lastClip = null; this.focused = null;
    this.transfers = new Transfers({ connect: () => this.newFs(), notify: (j) => this.emit('transfer', j), ask: (n) => this.askConflict(n) });
  }
  get own() { return this.conn.type === 'windows'; }
  target() { return { host: this.at ? this.at.host : this.conn.host, port: this.at ? this.at.port : net.portOf(this.conn), password: this.password, token: this.token, fp: this.trust ? '' : this.conn.fp }; }
  // Ohne Passwort: einmal am anderen PC nachfragen, danach gilt die Erlaubnis für alle Kanäle
  async auth() {
    if (!this.ask || this.token) return;
    if (!this.asking) this.asking = this.reach(() => A.askSession(this.target(), require('os').hostname(), (c) => this.emit('ask-code', c), (s) => { this.askSock = s; })).then((t) => { this.token = t; }).finally(() => { this.asking = null; this.askSock = null; });
    await this.asking;
  }
  // Schlüssel des Servers merken, sobald er sich mit dem Passwort ausgewiesen hat
  learn(info) { if (this.conn.fp && !this.trust) return; this.trust = false; if ((this.conn.fp || '') === info.fp) return; this.conn.fp = info.fp; store.patch(this.conn.id, { fp: info.fp }); }
  opened(p) { return p.catch((e) => { if (e.code === 'session') this.token = null; throw e; }); }
  // Verbinden; antwortet dort niemand (mehr), den PC unter einer neuen Adresse suchen und einmal wiederholen
  async reach(fn) {
    try { return await this.opened(fn()); } catch (e) {
      if (e.code === 'auth' && this.next && !this.token) { // Beim Ändern brach die Verbindung ab: Der PC kennt schon das neue
        const old = this.password; this.password = this.next; this.next = ''; try { const r = await this.opened(fn()); this.adopt(this.password); return r; } catch (e2) { if (e2.code === 'auth') { this.password = old; throw e; } this.next = this.password; this.password = old; throw e2; }
      }
      if (this.closing || !follow.lost(e) || !await this.moved()) throw e; return this.opened(fn()); }
  }
  moved() {
    if (!this.moving) this.moving = (async () => {
      const t = this.target(); const at = await follow.locate({ ...this.conn, host: t.host, port: t.port }, this.token ? { token: this.token } : { password: this.password }); if (!at || this.closing) return false;
      this.at = at; if (at.proven) this.keep(); this.emit('notice', `Der PC hat jetzt die Adresse ${at.host}.`); return true;
    })().catch(() => false).finally(() => { this.moving = null; });
    return this.moving;
  }
  // Auftrag an den anderen PC, der mit einem gleichnamigen Ereignis antwortet
  async order(msg, ms = 300000) {
    const c = this.ctl; if (!c || c.sock.destroyed) throw new Error('Die Verbindung ist gerade unterbrochen.');
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('Der andere PC hat nicht rechtzeitig geantwortet.')), ms); c.once(msg.op, (m) => { clearTimeout(t); res(m); }); c.once('close', () => { clearTimeout(t); rej(new Error('Die Verbindung ist abgerissen.')); }); c.send(msg); });
  }
  // Controller-Treiber am anderen PC einrichten lassen
  async padInstall() { const r = await this.order({ op: 'pad-driver' }); if (!r.ok) throw new Error(r.text); }
  // Virtueller Monitor am anderen PC. Gewünscht bleibt er auch nach einer kurzen Unterbrechung.
  // Netzwerkkarten beider Seiten, für die Warnung bei sehr hohen Datenraten
  async links() { const c = this.ctl; if (!this.own || !c) return { here: 0, there: 0, raw: false }; if (!c.speed) c.speed = linkSpeed(c.sock.localAddress).catch(() => 0); return { here: await c.speed, there: c.info.link || 0, raw: !!c.info.raw }; }
  async vmonInstall() { const r = await this.order({ op: 'vmon-driver' }); if (!r.ok) throw new Error(r.text); this.ctl.info.vmon = 'off'; this.vmonState(false); }
  async vmonSet(on, size) { this.vmon = on ? { ...size, auto: false } : 'off'; const r = await this.order({ op: 'vmon', on, ...size }, 45000); if (r.text) { this.vmon = null; throw new Error(r.text); } }
  vmonState(on) { this.emit('vmon', this.vmonNow = { kind: this.ctl?.info.vmon || '', on, none: !!this.ctl?.info.noMonitor }); }
  vmonStart(c) { const k = c.info.vmon; if (!k) return; this.vmonState(false); if (k === 'none' || k === 'other' || this.vmon === 'off' || !this.screen) return; c.send({ op: 'vmon', on: true, auto: true, ...this.screen(), ...(this.vmon || {}) }); }
  adopt(pw) { this.password = pw; this.next = ''; if (store.get(this.conn.id)) store.put({ id: this.conn.id, password: pw }); }
  // Passwort des anderen PCs ändern. Vorher merken, falls die Verbindung mitten drin abreißt.
  async changePassword(pw) {
    const c = this.ctl; if (!c || c.sock.destroyed || !c.info.setpw) throw new Error('Das geht nur mit einem Windows-PC ab RemoteLink 1.10, angemeldet mit dem Passwort.'); if (typeof pw !== 'string' || [...pw].length < 14) throw new Error('Das Passwort muss mindestens 14 Zeichen haben.');
    const key = await A.deriveKey(pw, Buffer.from(c.info.salt, 'base64')); this.next = pw; store.setNext(this.conn.id, pw);
    const r = await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('Der andere PC hat nicht geantwortet. Beim nächsten Verbinden probiert RemoteLink beide Passwörter.')), 10000); const done = (m) => { clearTimeout(t); res(m); }; c.once('password', done); c.once('close', () => { clearTimeout(t); rej(new Error('Die Verbindung ist abgerissen. Beim nächsten Verbinden probiert RemoteLink beide Passwörter.')); }); c.send({ op: 'password', key: key.toString('base64') }); });
    if (!r.ok) { this.next = ''; store.setNext(this.conn.id, ''); throw new Error(r.text); } this.adopt(pw); this.weak = false;
  }
  // Chat, Sprechen, Zeigen und Neustart gibt es mit Windows-PCs ab 1.15
  together() { const i = this.ctl && !this.ctl.sock.destroyed && this.ctl.info; return i && i.talk ? { cam: !!i.cam, rec: !!i.rec, rights: i.rights, safe: !!i.safeMode, off: !!i.off } : null; }
  tell(msg) { if (!this.together()) throw new Error('Die Verbindung ist gerade unterbrochen.'); this.ctl.send(msg); }
  async restart(safe) { const r = await this.order({ op: 'restart', safe }, 60000); if (!r.ok) throw new Error(r.text); }
  async shutdown() { const r = await this.order({ op: 'shutdown' }, 60000); if (!r.ok) throw new Error(r.text); }
  // Aufnahme beider Geräte; holen und bringen kann nur diese Seite
  get duo() {
    if (!this.duoO) this.duoO = new Duo({ send: (rec) => this.tell({ op: 'rec', rec }), changed: (v) => this.emit('rec', v), move: (here, list, dir, tell) => new Promise((res, rej) => {
      const over = (j) => (j.state === 'fertig' ? res() : rej(new Error(j.error || 'Abgebrochen.'))); this.transfers.add(here ? { kind: 'down', files: list, dir, tell, over, all: { do: 'both' } } : { kind: 'up', files: list.map((f) => f.path), dir, tell, over, all: { do: 'both' } }); }) }); return this.duoO;
  }
  async openTalk(win, id, kind) {
    const c = { win }; this.chans.set(id, c); const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); }; const end = () => { if (this.chans.get(id) === c) { this.chans.delete(id); send('close'); } };
    try {
      const r = await A.open(this.target(), kind); if (this.chans.get(id) !== c || dead()) { r.sock.destroy(); return; }
      c.sock = r.sock; c.send = (d) => { if (r.sock.writableLength < (kind === 'cam' ? 1 << 20 : 1 << 18)) r.f.write(d); }; send('open'); (async () => { for (;;) send('data', await r.f.frame(1 << 20)); })().catch(() => {}).finally(() => { r.sock.destroy(); end(); });
    } catch (e) { if (this.chans.get(id) === c) this.chans.delete(id); send('fail', { message: e.message }); }
  }
  keep() { if (this.at && follow.remember(this.conn, this.at) && this.onMoved) this.onMoved(); }
  emit(ev, d) { for (const w of this.windows) if (!w.isDestroyed()) w.webContents.send('session', ev, d); }

  attach(win) {
    this.windows.add(win);
    win.on('focus', () => { this.focused = win; this.pushClip(); });
    win.on('blur', () => { if (this.focused === win) this.focused = null; });
    win.on('closed', () => { this.windows.delete(win); this.fit(win, ''); for (const [id, c] of this.chans) if (c.win === win) this.closeChan(id); if (this.focused === win) this.focused = null; if (!this.windows.size) this.close(); });
    // Solange ein Fenster aktiv ist, lokale Änderungen der Zwischenablage mitnehmen
    if (!this.poll) this.poll = setInterval(() => { if (this.focused && ![...this.chans.values()].some((c) => c.game)) this.pushClip(); }, 500); // beim Spielen nicht: Auslesen hält kurz alles auf
  }

  // --- Nebenkanal (Steuerung bzw. SSH) ---
  // Nie zwei Nebenkanäle zugleich aufbauen, und keinen übrig lassen, wenn das Fenster inzwischen zu ist
  side() { if (!this.sideP) this.sideP = this.openSide().finally(() => { this.sideP = null; }); return this.sideP; }
  async openSide() {
    if (this.closing) return;
    if (this.own) {
      if (this.ctl && !this.ctl.sock.destroyed) return;
      await this.auth(); const c = await this.reach(() => A.Control.connect(this.target())); if (this.closing) { c.close(); return; } this.ctl = c; this.learn(c.info); this.lastClip = null;
      store.patch(this.conn.id, { macs: c.info.macs || [], lastUsed: Date.now(), pcid: c.info.salt }); this.conn.pcid = c.info.salt; this.keep();
      this.info = c.info; this.setMonitors(c.monitors);
      if (c.info.mini && !c.info.viewOnly && newer(require('electron').app.getVersion(), c.info.version)) c.send({ op: 'update' }); // Mini-Server zieht nach dem Trennen nach
      this.input = c.info.input || 0; const priv = (on) => { if (this.ctl === c) this.emit('privacy', this.privacy = { can: !!c.info.privacy, on, input: this.input, display: !!c.info.display }); }; this.emit('setpw', { can: !!c.info.setpw, store: store.canEncrypt(), weak: !!c.info.setpw && [...(this.password || '')].length < 14 && !((this.conn.pwLater || 0) > Date.now()) }); priv(false); c.on('privacy', priv); c.on('close', () => priv(false));
      c.on('monitors', (m) => this.setMonitors(m)); c.on('clipboard', (t) => this.remoteClip(t)); c.on('notice', (t) => this.emit('notice', t)); this.emit('together', this.together()); c.on('close', () => { if (this.ctl === c) { this.emit('together', null); if (this.duoO) this.duoO.link(false); } }); c.on('rec', (m) => this.duo.on(m.rec)); if (this.duoO) this.duoO.link(true); c.on('rights', (m) => { c.info.rights = m; this.emit('rights', m); }); for (const ev of ['chat', 'call', 'ended']) c.on(ev, (m) => this.emit(ev, m)); c.on('display', (m) => this.emit('display', m)); c.on('vmon', (m) => { if (this.ctl !== c) return; if (m.text) this.emit('notice', m.text); this.vmonState(!!m.on); }); this.vmonStart(c); for (const f of this.fits.values()) c.send({ op: 'display', ...f });
      this.pushClip();
    } else if (this.conn.ssh) {
      if (this.ssh && !this.ssh.closed) return;
      this.ssh = await this.newFs();
      if (this.conn.type === 'mac') {
        this.ssh.watchClipboard((t) => this.remoteClip(t));
        this.lastClip = null; this.pushClip();
        this.ssh.macMonitors().then((m) => { if (m.length > 1) this.setMonitors(m); }, () => {});
      }
    }
  }
  // Auflösung dort an den Bildschirm anpassen, auf dem dieses Fenster liegt
  fit(win, monitor, [w, h] = [0, 0]) {
    const old = this.fits.get(win); if (old && old.monitor === monitor && old.w === w && old.h === h) return; const send = (m) => { if (this.ctl && this.ctl.info.display) this.ctl.send({ op: 'display', ...m }); };
    this.fits.delete(win); if (old && old.monitor !== monitor && ![...this.fits.values()].some((f) => f.monitor === old.monitor)) send({ monitor: old.monitor, w: 0 }); if (monitor) { const f = { monitor, w, h }; this.fits.set(win, f); send(f); }
  }
  setMonitors(m) { this.monitors = m; this.emit('monitors', m); }
  newFs() {
    if (this.own) return this.auth().then(() => this.reach(() => A.Files.connect(this.target())));
    if (!this.conn.ssh) return Promise.reject(new Error('Für Dateien bei dieser Verbindung „SSH“ einschalten (Verbindung bearbeiten).'));
    return Ssh.connect(sshTarget(this.conn, this.password));
  }
  async files() { if (!this.fs || this.fs.closed) { if (!this.fsP) this.fsP = this.newFs().finally(() => { this.fsP = null; }); this.fs = await this.fsP; if (this.closing) this.fs.close(); } return this.fs; }

  // --- Bildschirmkanäle ---
  async openChan(win, id, monitor) {
    const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); };
    const c = { win }; this.chans.set(id, c);
    try {
      let s;
      if (this.own) { await this.auth(); if (dead()) return; const r = await this.reach(() => A.open(this.target(), 'screen', { monitor: monitor || '' })); this.learn(r.info); s = r.f.release(); } else s = await this.vnc();
      if (this.chans.get(id) !== c || dead()) { s.destroy(); return; }
      c.sock = s; this.worked = true; send('open');
      s.on('data', (d) => { if (!dead()) send('data', d); }); s.on('error', () => {}); s.on('close', () => { this.chans.delete(id); send('close'); });
      s.resume();
      this.side().catch((e) => { if (!this.own) this.emit('notice', `Dateien/Zwischenablage: ${e.message}`); });
    } catch (e) { this.chans.delete(id); send('fail', { code: e.code, auth: !!e.auth, message: this.worked ? net.explain(e, this.conn) : (await net.why(e, this.conn)).hint }); /* genauer nachsehen nur, wenn es noch nie geklappt hat */ }
  }
  // Beim Mac läuft auch das VNC durch SSH: Apples Bildschirmfreigabe schützt sonst nur die Anmeldung
  async vnc() {
    const port = net.portOf(this.conn); if (this.conn.type !== 'mac' || !this.conn.ssh || this.plain) return net.tcp(this.conn.host, port, 10000);
    try { await this.side(); return await this.ssh.forward(port); } catch (e) {
      (await net.tcp(this.conn.host, port, 5000)).destroy(); // Mac gar nicht erreichbar: das ist dann der Fehler
      throw Object.assign(new Error(e.message), { code: 'ssh', auth: !!e.auth });
    }
  }
  closeChan(id) { const c = this.chans.get(id); if (!c) return; this.chans.delete(id); if (c.sock) c.sock.destroy(); }

  // Hilfsprogramm der App am Mac erreichen, über SSH. Läuft die App dort nicht, wird sie gestartet.
  async macHelper(gone, what) {
    try { await this.side(); } catch (e) { throw Object.assign(new Error(e.message), { code: 'ssh' }); } if (!this.ssh || gone()) return null;
    const p = process.env.REMOTELINK_BILD_SOCKET || `${this.ssh.home}/Library/Application Support/RemoteLink/bild.sock`; let s = null;
    for (let i = 0; !s && i < 8; i++) {
      s = await this.ssh.local(p).catch(() => null); if (s || gone()) break;
      if (i === 0) await this.ssh.exec('open -ga RemoteLink').catch(() => { throw Object.assign(new Error(`Für ${what} muss RemoteLink (ab 1.9) auch am Mac installiert sein.`), { code: 'noapp' }); }); await new Promise((r) => setTimeout(r, 1200));
    }
    if (gone()) { if (s) s.destroy(); return null; } if (!s) throw Object.assign(new Error(`RemoteLink antwortet am Mac nicht. Für ${what} dort mindestens Version 1.9 installieren.`), { code: 'noapp' }); return s;
  }
  // Mac als Video
  async openVideo(win, id, wish) {
    const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); };
    const c = { win }; this.chans.set(id, c); const gone = () => this.chans.get(id) !== c || dead();
    try {
      const s = await this.macHelper(gone, 'flüssiges Video'); if (!s) return;
      c.sock = s; send('open'); s.on('data', (d) => send('data', d)); s.on('error', () => {}); s.on('close', () => { this.chans.delete(id); send('close'); }); s.write(`${JSON.stringify(wish)}\n`);
    } catch (e) { this.chans.delete(id); send('fail', { code: e.code, message: e.message }); }
  }

  // --- Spielemodus und Analyse: Bild über einen eigenen Kanal, je Rahmen 8 Byte Ankunftszeit voran ---
  async openGame(win, id, type, wish) {
    const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); }; const c = { win, game: type === 'game' }; this.chans.set(id, c); const gone = () => this.chans.get(id) !== c || dead(); const now = clock;
    try {
      await this.auth(); if (gone()) return; const r = await this.reach(() => A.open(this.target(), type)); if (gone()) { r.sock.destroy(); return; }
      if (!r.info.game) { r.sock.destroy(); throw Object.assign(new Error('Der Server auf dem anderen PC ist zu alt für den Spielemodus. Er braucht RemoteLink 1.12 oder neuer.'), { code: 'old' }); }
      const { f, sock } = r; c.sock = sock; c.send = (d) => f.write(d); f.writeJSON(wish); send('open'); this.padDriver = !!r.info.padDriver; const t0 = now();
      // Uhren angleichen: Die schnellste von mehreren Antworten ist am genauesten
      const pings = []; const ping = () => f.writeJSON({ op: 'ping', t: now() }); if (type === 'game') { ping(); c.tick = setInterval(ping, 500); }
      let net = 0; let first = 0;
      (async () => {
        for (;;) {
          const b = await f.frame(64 << 20); const t = now();
          if (b[0] === 2) { net += b.length; if (!first) first = t; continue; }
          if (b[0] === 0) {
            const m = JSON.parse(b.toString('utf8', 1)); if ('pong' in m) { const rtt = t - m.pong; pings.push({ rtt, off: m.pong + rtt / 2 - m.now, t }); while (pings[0].t < t - 20000) pings.shift(); send('clock', pings.reduce((a, x) => (x.rtt < a.rtt ? x : a))); continue; }
            if (m.step === 'netz') send('net', { rtt: t - t0 }); else if (m.net) { send('net', { mbit: net * 8 / 1e3 / Math.max(1, t - first) }); }
          }
          const d = Buffer.allocUnsafe(8 + b.length); d.writeDoubleBE(t, 0); b.copy(d, 8); send('data', d);
        }
      })().catch(() => {}).finally(() => { clearInterval(c.tick); sock.destroy(); if (this.chans.get(id) === c) { this.chans.delete(id); send('close'); } });
    } catch (e) { if (this.chans.get(id) === c) this.chans.delete(id); send('fail', { code: e.code, message: e.message }); }
  }

  // --- Ton des anderen Geräts: Rahmen aus Art (0 Angaben als JSON, 1 Ton mit 16 Bit) und Daten ---
  async openAudio(win, id, { mute, low, auto }) {
    const old = [...this.chans].find(([, c]) => c.audio); if (old) { if (auto && old[1].win !== win) return; const o = old[1].win; this.closeChan(old[0]); if (!o.isDestroyed()) o.webContents.send('chan', old[0], 'taken'); }
    const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); }; const c = { win, audio: true }; this.chans.set(id, c); const gone = () => this.chans.get(id) !== c || dead();
    const end = () => { if (this.chans.get(id) === c) { this.chans.delete(id); send('close'); } };
    try {
      if (this.own) {
        await this.auth(); if (gone()) return; const r = await this.reach(() => A.open(this.target(), 'audio')); if (gone()) { r.sock.destroy(); return; }
        if (!r.info.audio) { r.sock.destroy(); throw Object.assign(new Error('Der Server auf dem anderen PC ist zu alt für Ton. Er braucht RemoteLink 1.9 oder neuer.'), { code: 'old' }); }
        c.sock = r.sock; r.f.writeJSON({ mute: !!mute, low: !!low }); send('open'); (async () => { for (;;) send('data', await r.f.frame(1 << 20)); })().catch(() => {}).finally(() => { r.sock.destroy(); end(); });
      } else {
        const s = await this.macHelper(gone, 'Ton'); if (!s) return; c.sock = s; send('open'); let b = Buffer.alloc(0);
        s.on('data', (d) => {
          b = b.length ? Buffer.concat([b, d]) : d;
          while (b.length >= 10 && b.length >= 10 + b.readUInt32BE(0)) { const n = 10 + b.readUInt32BE(0); const p = b.subarray(10, n); if (b[4] === 3) { const f = `${b.readUInt16BE(6)}`; if (c.fmt !== f) { c.fmt = f; send('data', Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify({ rate: Number(f), ch: 2 }))])); } send('data', Buffer.concat([Buffer.from([1]), p])); } else if (!b[4]) send('data', Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify({ error: p.toString() }))])); b = b.subarray(n); }
        });
        s.on('error', () => {}); s.on('close', end); s.write(`${JSON.stringify({ x: 0, y: 0, w: 1, h: 1, codecs: 0, audio: true })}\n`);
      }
    } catch (e) { if (this.chans.get(id) === c) this.chans.delete(id); send('fail', { code: e.code, message: e.message }); }
  }

  // --- Zwischenablage ---
  async pushClip() {
    if (this.conn.clipboard === false) return;
    let t; try { t = await clipboard.readText(); } catch { return; }
    if (this.closing || !this.focused) return;
    if (!t || t.length > 2e6 || norm(t) === this.lastClip) return;
    if (this.own && (!this.ctl || this.ctl.sock.destroyed)) return;
    this.lastClip = norm(t);
    if (this.own) { this.ctl.send({ op: 'clipboard', text: t }); } else if (this.conn.type === 'mac' && this.ssh && !this.ssh.closed) this.ssh.setClipboard(t).catch(() => {}); else if (this.focused) this.focused.webContents.send('session', 'clip-to-vnc', t);
  }
  async remoteClip(t) {
    if (this.conn.clipboard === false || !t || norm(t) === this.lastClip) return;
    this.lastClip = norm(t);
    try { await clipboard.writeText(process.platform === 'win32' ? norm(t).replace(/\n/g, '\r\n') : norm(t)); } catch { return; }
    this.emit('clip-received');
  }

  async askConflict(name) {
    const w = this.focused || [...this.windows][0]; if (!w) return { do: 'skip' };
    const r = await dialog.showMessageBox(w, { type: 'question', title: 'Datei existiert bereits', message: `„${name}“ gibt es am Ziel schon.`, buttons: ['Beide behalten', 'Ersetzen', 'Überspringen'], defaultId: 0, cancelId: 2, checkboxLabel: 'Für alle weiteren Dateien', noLink: true });
    return { do: ['both', 'replace', 'skip'][r.response], all: r.checkboxChecked };
  }
  close() {
    if (this.closing) return; this.closing = true; if (this.askSock) this.askSock.destroy(); clearInterval(this.poll); const rec = this.duoO && this.duoO.busy; if (rec) this.duoO.cancel('Die Verbindung wurde beendet.'); // auch der andere PC soll aufhören
    for (const j of this.transfers.jobs) this.transfers.cancel(j.id);
    for (const id of [...this.chans.keys()]) this.closeChan(id);
    for (const x of [this.ssh, this.fs]) if (x) x.close(); const c = this.ctl; if (c) { if (rec) setTimeout(() => c.close(), 400); else c.close(); }
    this.onEnd(this);
  }
}

function sshTarget(conn, password) {
  return { host: conn.host, port: Number(conn.sshPort) || 22, user: conn.sshUser || conn.user, password,
    hostKey: { get: (h) => store.hostKey(h), set: (h, k) => store.setHostKey(h, k),
      confirm: async (host) => (await dialog.showMessageBox({ type: 'warning', title: 'Schlüssel geändert', message: `Der SSH-Schlüssel von ${host} ist anders als beim letzten Mal.`, detail: 'Das ist normal, wenn das Gerät neu installiert wurde oder die Adresse jetzt zu einem anderen Gerät gehört. Sonst lieber abbrechen.', buttons: ['Abbrechen', 'Neuem Schlüssel vertrauen'], defaultId: 0, cancelId: 0, noLink: true })).response === 1 } };
}
module.exports = { Session, sshTarget };
