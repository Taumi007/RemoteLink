'use strict';
// Dateien (SFTP), Zwischenablage und Monitorliste über SSH – für Macs und andere VNC-Ziele.
const { Client } = require('ssh2'); const crypto = require('crypto');

const sshError = (e, host) => {
  if (e.friendly) return e;
  let m = e.message;
  if (e.level === 'client-authentication') m = 'SSH-Anmeldung abgelehnt: Benutzer oder Passwort stimmt nicht. Beim Mac den Kurznamen verwenden (Name des Benutzerordners).';
  else if (e.code === 'ECONNREFUSED') m = `Auf ${host} ist SSH nicht eingeschaltet. Mac: Systemeinstellungen → Allgemein → Teilen → „Entfernte Anmeldung“.`;
  else if (e.level === 'client-timeout' || e.code === 'ETIMEDOUT') m = `Keine SSH-Antwort von ${host}.`;
  return Object.assign(new Error(m), { friendly: true, auth: e.level === 'client-authentication' });
};
const sftpError = (e) => new Error(e.code === 2 ? 'Nicht gefunden.' : e.code === 3 ? 'Zugriff verweigert.' : e.code === 4 ? `Vorgang fehlgeschlagen (${e.message}).` : e.message);
const P = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(sftpError(e)) : res(r))));

class Ssh {
  // hostKey: {get, set, confirm} – merkt sich den Fingerabdruck beim ersten Mal
  static connect({ host, port = 22, user, password, hostKey }) {
    return new Promise((res, rej) => {
      const c = new Client(); const s = new Ssh(); s.c = c; s.closed = false; const id = `${host}:${port}`;
      c.on('ready', () => c.sftp((e, sftp) => {
        if (e) { c.end(); return rej(sshError(e, host)); }
        s.sftp = sftp; sftp.on('error', () => {});
        sftp.realpath('.', (e2, home) => { s.home = home || '/'; s.places = [{ name: 'Benutzerordner', path: s.home, dir: true }, ...['Desktop', 'Documents', 'Downloads'].map((n) => ({ name: { Documents: 'Dokumente', Desktop: 'Schreibtisch' }[n] || n, path: `${s.home}/${n}`, dir: true }))]; res(s); });
        return undefined;
      }));
      c.on('error', (e) => { s.closed = true; rej(s.keyErr || sshError(e, host)); });
      c.on('close', () => { s.closed = true; rej(s.keyErr || sshError(new Error('SSH-Verbindung wurde beendet.'), host)); });
      c.on('keyboard-interactive', (n, i, l, prompts, done) => done(prompts.map(() => password)));
      c.connect({ host, port, username: user, password, tryKeyboard: true, readyTimeout: 12000, keepaliveInterval: 15000, keepaliveCountMax: 3,
        hostVerifier: (key, cb) => {
          const fp = crypto.createHash('sha256').update(key).digest('base64'); const known = hostKey.get(id);
          if (!known) { hostKey.set(id, fp); return cb(true); }
          if (known === fp) return cb(true);
          hostKey.confirm(host).then((ok) => { if (ok) hostKey.set(id, fp); else s.keyErr = Object.assign(new Error('Der SSH-Schlüssel des Geräts hat sich geändert. Verbindung abgebrochen.'), { friendly: true }); cb(ok); });
          return undefined;
        } });
    });
  }
  get sep() { return '/'; }
  async list(p) {
    const dir = p || '/'; const l = await P((cb) => this.sftp.readdir(dir, cb)); const out = [];
    for (const e of l) {
      if (e.filename.startsWith('.')) continue;
      let a = e.attrs;
      if (a.isSymbolicLink()) { try { a = await P((cb) => this.sftp.stat(`${dir}/${e.filename}`, cb)); } catch { continue; } }
      // macOS liefert Umlaute zerlegt (NFD); den Originalnamen für Zugriffe aufheben
      out.push({ name: e.filename, dir: a.isDirectory(), size: a.size, mtime: a.mtime * 1000 });
    }
    return out;
  }
  async stat(p) { try { const a = await P((cb) => this.sftp.stat(p, cb)); return { dir: a.isDirectory(), size: a.size, mtime: a.mtime * 1000 }; } catch (e) { if (e.message === 'Nicht gefunden.') return null; throw e; } }
  async mkdir(p) { const s = await this.stat(p); if (s && s.dir) return; await P((cb) => this.sftp.mkdir(p, cb)); }
  async rename(a, b) { if (await this.stat(b)) throw new Error('Existiert bereits.'); await P((cb) => this.sftp.rename(a, b, cb)); }
  async remove(p) {
    if (!p.startsWith('/') || p.replace(/\/+$/, '') === '' || p.split('/').includes('..')) throw new Error('Dieser Ordner kann nicht gelöscht werden.');
    const a = await P((cb) => this.sftp.lstat(p, cb));
    if (!a.isDirectory()) return P((cb) => this.sftp.unlink(p, cb));
    for (const e of await P((cb) => this.sftp.readdir(p, cb))) if (e.filename !== '.' && e.filename !== '..') await this.remove(`${p}/${e.filename}`);
    return P((cb) => this.sftp.rmdir(p, cb));
  }
  async read(p, sink) {
    const st = await this.stat(p); if (!st) throw new Error('Nicht gefunden.');
    const rs = this.sftp.createReadStream(p, { highWaterMark: 256 << 10 });
    rs.on('error', () => {}); // auch Nachzügler beim Schließen
    try { for await (const b of rs) await sink(b); } catch (e) { rs.destroy(); throw e.code ? sftpError(e) : e; }
    return st;
  }
  async write(p, { size, mtime }, source) {
    const tmp = p.replace(/[^/]+$/, (n) => `.${n}.${crypto.randomBytes(4).toString('hex')}.teil`); let total = 0;
    const h = await P((cb) => this.sftp.open(tmp, 'w', cb));
    try {
      // Mehrere Blöcke gleichzeitig, sonst bremst die Laufzeit über VPN
      const run = new Set(); let err = null;
      for await (const b of source) for (let o = 0; o < b.length; o += 32768) {
        const part = b.subarray(o, o + 32768); const pos = total; total += part.length;
        const w = P((cb) => this.sftp.write(h, part, 0, part.length, pos, cb)).catch((e) => { err = err || e; }).finally(() => run.delete(w));
        run.add(w); if (run.size >= 32) await Promise.race(run); if (err) throw err;
      }
      await Promise.all(run); if (err) throw err;
      if (total !== size) throw new Error('Datei unvollständig übertragen.');
      if (mtime) await P((cb) => this.sftp.futimes(h, mtime / 1000, mtime / 1000, cb)).catch(() => {});
      await P((cb) => this.sftp.close(h, cb));
      await P((cb) => this.sftp.ext_openssh_rename(tmp, p, cb)).catch(async () => { await P((cb) => this.sftp.unlink(p, cb)).catch(() => {}); await P((cb) => this.sftp.rename(tmp, p, cb)); });
    } catch (e) { this.sftp.close(h, () => {}); this.sftp.unlink(tmp, () => {}); throw e; }
  }
  exec(cmd, input) {
    return new Promise((res, rej) => this.c.exec(cmd, (e, ch) => {
      if (e) return rej(e);
      const out = []; let code = 0; ch.on('data', (d) => out.push(d)); ch.stderr.resume(); ch.on('exit', (c) => { code = c; });
      ch.on('close', () => (code ? rej(new Error(`Befehl endete mit ${code}`)) : res(Buffer.concat(out).toString('utf8'))));
      ch.end(input); return undefined;
    }));
  }
  // Verbindung zu einem Dienst auf dem Gerät selbst, durch SSH verschlüsselt
  forward(port) { return new Promise((res, rej) => { this.c.forwardOut('127.0.0.1', 0, '127.0.0.1', port, (e, ch) => (e ? rej(new Error(e.reason === 1 ? 'SSH ist dort eingeschaltet, erlaubt aber keine Weiterleitung.' : 'Die Bildschirmfreigabe ist über SSH nicht erreichbar.')) : res(ch))); }); }
  // Bildschirmvideo: Dateisocket der App RemoteLink am Mac, nur für denselben Benutzer erreichbar
  local(p) { return new Promise((res, rej) => { this.c.openssh_forwardOutStreamLocal(p, (e, ch) => (e ? rej(e) : res(ch))); }); }
  // --- Mac: Zwischenablage mit vollem Unicode ---
  setClipboard(t) { return this.exec('LC_CTYPE=UTF-8 pbcopy', Buffer.from(t.replace(/\r\n/g, '\n'), 'utf8')); }
  watchClipboard(cb) {
    // Der Punkt je Runde beendet die Schleife am Mac, sobald die Verbindung weg ist.
    const loop = 'export LC_CTYPE=UTF-8; l=-; while echo .; do c=$(pbpaste -Prefer txt | head -c 2000000 | base64 | tr -d "\\n"); if [ "$c" != "$l" ]; then l=$c; echo "=$c"; fi; sleep 1; done';
    this.c.exec(`/bin/sh -c '${loop}'`, (e, ch) => {
      if (e) return; let buf = ''; let first = true; this.clipCh = ch; ch.stderr.resume();
      ch.on('data', (d) => {
        buf += d.toString('latin1'); let i;
        while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l[0] === '=') { if (!first && l.length > 1) cb(Buffer.from(l.slice(1), 'base64').toString('utf8')); first = false; } }
      });
    });
  }
  // Monitoranordnung des Mac als Anteile am Gesamtbild
  async macMonitors() {
    const js = 'ObjC.import("AppKit");JSON.stringify($.NSScreen.screens.js.map(function(s){var f=s.frame;return [f.origin.x,f.origin.y,f.size.width,f.size.height]}))';
    const l = JSON.parse(await this.exec(`osascript -l JavaScript -e '${js}'`));
    if (!Array.isArray(l) || !l.length || !l.every((r) => r.length === 4 && r.every(Number.isFinite))) return [];
    const x0 = Math.min(...l.map((r) => r[0])); const x1 = Math.max(...l.map((r) => r[0] + r[2])); const y0 = Math.min(...l.map((r) => r[1])); const y1 = Math.max(...l.map((r) => r[1] + r[3]));
    const W = x1 - x0; const H = y1 - y0; // Ursprung bei macOS: unten links
    return l.map((r, i) => ({ name: `Monitor ${i + 1}`, x: (r[0] - x0) / W, y: (y1 - r[1] - r[3]) / H, w: r[2] / W, h: r[3] / H })).sort((a, b) => a.x - b.x);
  }
  close() { this.closed = true; this.c.end(); }
}
module.exports = { Ssh };
