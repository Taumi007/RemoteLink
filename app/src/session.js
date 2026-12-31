'use strict';
const { clipboard, dialog } = require('electron'); const { randomUUID } = require('crypto');
const A = require('./link'); const net = require('./net'); const { Ssh } = require('./ssh'); const { Transfers } = require('./transfer'); const store = require('./store'); const follow = require('./follow');

const norm = (t) => t.replace(/\r\n/g, '\n');

// Eine Sitzung = ein Zielgerät; mehrere Fenster (Monitore) teilen sie sich.
class Session {
  constructor(conn, password, onEnd, ask = false, token = null) {
    this.ask = ask; this.token = token; this.privacy = { can: false, on: false };
    this.id = randomUUID(); this.conn = conn; this.password = password; this.onEnd = onEnd; this.windows = new Set(); this.chans = new Map(); this.monitors = []; this.lastClip = null; this.focused = null;
    this.transfers = new Transfers({ connect: () => this.newFs(), notify: (j) => this.emit('transfer', j), ask: (n) => this.askConflict(n) });
  }
  get own() { return this.conn.type === 'windows'; }
  target() { return { host: this.at ? this.at.host : this.conn.host, port: this.at ? this.at.port : net.portOf(this.conn), password: this.password, token: this.token }; }
  // Ohne Passwort: einmal am anderen PC nachfragen, danach gilt die Erlaubnis für alle Kanäle
  async auth() {
    if (!this.ask || this.token) return;
    if (!this.asking) this.asking = this.reach(() => A.askSession(this.target(), require('os').hostname(), (c) => this.emit('ask-code', c), (s) => { this.askSock = s; })).then((t) => { this.token = t; }).finally(() => { this.asking = null; this.askSock = null; });
    await this.asking;
  }
  opened(p) { return p.catch((e) => { if (e.code === 'session') this.token = null; throw e; }); }
  // Verbinden; antwortet dort niemand (mehr), den PC unter einer neuen Adresse suchen und einmal wiederholen
  async reach(fn) {
    try { return await this.opened(fn()); } catch (e) { if (this.closing || !follow.lost(e) || !await this.moved()) throw e; return this.opened(fn()); }
  }
  moved() {
    if (!this.moving) this.moving = (async () => {
      const t = this.target(); const at = await follow.locate({ ...this.conn, host: t.host, port: t.port }, this.token ? { token: this.token } : { password: this.password }); if (!at || this.closing) return false;
      this.at = at; if (at.proven) this.keep(); this.emit('notice', `Der PC hat jetzt die Adresse ${at.host}.`); return true;
    })().catch(() => false).finally(() => { this.moving = null; });
    return this.moving;
  }
  keep() { if (this.at && follow.remember(this.conn, this.at) && this.onMoved) this.onMoved(); }
  emit(ev, d) { for (const w of this.windows) if (!w.isDestroyed()) w.webContents.send('session', ev, d); }

  attach(win) {
    this.windows.add(win);
    win.on('focus', () => { this.focused = win; this.pushClip(); });
    win.on('blur', () => { if (this.focused === win) this.focused = null; });
    win.on('closed', () => { this.windows.delete(win); for (const [id, c] of this.chans) if (c.win === win) this.closeChan(id); if (this.focused === win) this.focused = null; if (!this.windows.size) this.close(); });
    // Solange ein Fenster aktiv ist, lokale Änderungen der Zwischenablage mitnehmen
    if (!this.poll) this.poll = setInterval(() => { if (this.focused) this.pushClip(); }, 500);
  }

  // --- Nebenkanal (Steuerung bzw. SSH) ---
  async side() {
    if (this.closing) return;
    if (this.own) {
      if (this.ctl && !this.ctl.sock.destroyed) return;
      await this.auth(); const c = await this.reach(() => A.Control.connect(this.target())); this.ctl = c; this.lastClip = null;
      store.patch(this.conn.id, { macs: c.info.macs || [], lastUsed: Date.now(), pcid: c.info.salt }); this.conn.pcid = c.info.salt; this.keep();
      this.info = c.info; this.setMonitors(c.monitors);
      this.input = c.info.input || 0; const priv = (on) => { if (this.ctl === c) this.emit('privacy', this.privacy = { can: !!c.info.privacy, on, input: this.input }); }; priv(false); c.on('privacy', priv); c.on('close', () => priv(false));
      c.on('monitors', (m) => this.setMonitors(m)); c.on('clipboard', (t) => this.remoteClip(t)); c.on('notice', (t) => this.emit('notice', t));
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
  setMonitors(m) { this.monitors = m; this.emit('monitors', m); }
  newFs() {
    if (this.own) return this.auth().then(() => this.reach(() => A.Files.connect(this.target())));
    if (!this.conn.ssh) return Promise.reject(new Error('Für Dateien bei dieser Verbindung „SSH“ einschalten (Verbindung bearbeiten).'));
    return Ssh.connect(sshTarget(this.conn, this.password));
  }
  async files() { if (!this.fs || this.fs.closed) { if (!this.fsP) this.fsP = this.newFs().finally(() => { this.fsP = null; }); this.fs = await this.fsP; } return this.fs; }

  // --- Bildschirmkanäle ---
  async openChan(win, id, monitor) {
    const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); };
    const c = { win }; this.chans.set(id, c);
    try {
      let s;
      if (this.own) { await this.auth(); if (dead()) return; const r = await this.reach(() => A.open(this.target(), 'screen', { monitor: monitor || '' })); s = r.f.release(); } else s = await net.tcp(this.conn.host, net.portOf(this.conn), 10000);
      if (this.chans.get(id) !== c || dead()) { s.destroy(); return; }
      c.sock = s; send('open');
      s.on('data', (d) => { if (!dead()) send('data', d); }); s.on('error', () => {}); s.on('close', () => { this.chans.delete(id); send('close'); });
      s.resume();
      this.side().catch((e) => { if (!this.own) this.emit('notice', `Dateien/Zwischenablage: ${e.message}`); });
    } catch (e) { this.chans.delete(id); send('fail', { code: e.code, message: net.explain(e, this.conn) }); }
  }
  closeChan(id) { const c = this.chans.get(id); if (!c) return; this.chans.delete(id); if (c.sock) c.sock.destroy(); }

  // Mac als Video: Läuft die App dort nicht, wird sie über SSH gestartet
  async openVideo(win, id, wish) {
    const dead = () => win.isDestroyed(); const send = (ev, d) => { if (!dead()) win.webContents.send('chan', id, ev, d); };
    const c = { win }; this.chans.set(id, c); const gone = () => this.chans.get(id) !== c || dead();
    try {
      try { await this.side(); } catch (e) { throw Object.assign(new Error(e.message), { code: 'ssh' }); } if (!this.ssh || gone()) return; const p = process.env.REMOTELINK_BILD_SOCKET || `${this.ssh.home}/Library/Application Support/RemoteLink/bild.sock`; let s = null;
      for (let i = 0; !s && i < 8; i++) {
        s = await this.ssh.local(p).catch(() => null); if (s || gone()) break;
        if (i === 0) await this.ssh.exec('open -ga RemoteLink').catch(() => { throw Object.assign(new Error('Für flüssiges Video muss RemoteLink (ab 1.9) auch am Mac installiert sein.'), { code: 'noapp' }); }); await new Promise((r) => setTimeout(r, 1200));
      }
      if (!s) throw Object.assign(new Error('RemoteLink antwortet am Mac nicht. Für flüssiges Video dort mindestens Version 1.9 installieren.'), { code: 'noapp' });
      if (gone()) { s.destroy(); return; }
      c.sock = s; send('open'); s.on('data', (d) => send('data', d)); s.on('error', () => {}); s.on('close', () => { this.chans.delete(id); send('close'); }); s.write(`${JSON.stringify(wish)}\n`);
    } catch (e) { this.chans.delete(id); send('fail', { code: e.code, message: e.message }); }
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
    if (this.closing) return; this.closing = true; if (this.askSock) this.askSock.destroy(); clearInterval(this.poll);
    for (const j of this.transfers.jobs) this.transfers.cancel(j.id);
    for (const id of [...this.chans.keys()]) this.closeChan(id);
    for (const x of [this.ctl, this.ssh, this.fs]) if (x) x.close();
    this.onEnd(this);
  }
}

function sshTarget(conn, password) {
  return { host: conn.host, port: Number(conn.sshPort) || 22, user: conn.sshUser || conn.user, password,
    hostKey: { get: (h) => store.hostKey(h), set: (h, k) => store.setHostKey(h, k),
      confirm: async (host) => (await dialog.showMessageBox({ type: 'warning', title: 'Schlüssel geändert', message: `Der SSH-Schlüssel von ${host} ist anders als beim letzten Mal.`, detail: 'Das ist normal, wenn das Gerät neu installiert wurde oder die Adresse jetzt zu einem anderen Gerät gehört. Sonst lieber abbrechen.', buttons: ['Abbrechen', 'Neuem Schlüssel vertrauen'], defaultId: 0, cancelId: 0, noLink: true })).response === 1 } };
}
module.exports = { Session, sshTarget };
