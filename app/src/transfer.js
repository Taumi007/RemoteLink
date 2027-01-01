'use strict';
// Übertragungen (Dateien und Ordner) in beide Richtungen, nacheinander, mit Fortschritt und Abbruch.
const fs = require('fs'); const fsp = fs.promises; const path = require('path');

// Namen kommen von der Gegenstelle: nie als Pfad verwenden und Windows-Sonderfälle entschärfen.
function safeName(n) {
  let s = String(n).normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`;
  return s && s !== '.' && s !== '..' ? s : '_';
}
const variant = (n, i) => { const m = n.match(/^(.+?)(\.[^.]*)?$/); return `${m[1]} (${i})${m[2] || ''}`; };

class Transfers {
  constructor({ connect, notify, ask }) { this.connect = connect; this.notify = notify; this.ask = ask; this.jobs = []; this.running = false; this.n = 0; }
  add(job) {
    const j = { id: ++this.n, state: 'wartet', done: 0, total: 0, name: '', ...job }; this.jobs.push(j); this.push(j); this.run(); return j.id;
  }
  push(j) { if (j.tell && j.total) j.tell(Math.floor(j.done / j.total * 100)); this.notify({ id: j.id, kind: j.kind, name: j.name, state: j.state, done: j.done, total: j.total, error: j.error, target: j.kind === 'down' ? j.result : undefined }); }
  cancel(id) { const j = this.jobs.find((x) => x.id === id); if (j && ['wartet', 'läuft'].includes(j.state)) { j.cancelled = true; if (j.state === 'wartet') { j.state = 'abgebrochen'; this.push(j); if (j.over) j.over(j); } } }
  async run() {
    if (this.running) return; this.running = true;
    try {
      for (;;) {
        const j = this.jobs.find((x) => x.state === 'wartet'); if (!j) break;
        j.state = 'läuft'; this.push(j);
        try {
          if (!this.fs || this.fs.closed) this.fs = await this.connect();
          await (j.kind === 'up' ? this.up(j) : this.down(j)); j.state = 'fertig';
        } catch (e) { j.state = j.cancelled ? 'abgebrochen' : 'fehler'; j.error = e.message; }
        this.push(j); if (j.over) j.over(j);
      }
    } finally { this.running = false; if (this.fs) { this.fs.close(); this.fs = null; } }
  }
  tick(j, n) { if (j.cancelled) throw new Error('Abgebrochen'); j.done += n; const t = Date.now(); if (!j.t || t - j.t > 150) { j.t = t; this.push(j); } }
  async resolve(j, exists, name) {
    if (!(await exists(name))) return name;
    const a = j.all || await this.ask(name); if (a.all) j.all = a;
    if (a.do === 'skip') return null; if (a.do === 'replace') return name;
    for (let i = 2; ; i++) { const v = variant(name, i); if (!(await exists(v))) return v; }
  }
  async up(j) {
    const items = []; const walk = async (src, rel) => {
      const st = await fsp.stat(src);
      if (st.isDirectory()) { items.push({ dir: true, rel }); for (const n of await fsp.readdir(src)) { const l = await fsp.lstat(path.join(src, n)); if (!l.isSymbolicLink()) await walk(path.join(src, n), [...rel, n]); } } else if (st.isFile()) { items.push({ src, rel, size: st.size, mtime: st.mtimeMs }); j.total += st.size; }
    };
    for (const p of j.files) await walk(p, [path.basename(p)]);
    const join = (...a) => a.reduce((x, y) => (x.endsWith(this.fs.sep) ? x + y : x + this.fs.sep + y));
    for (const it of items) {
      j.name = it.rel.join('/'); const dir = join(j.dir, ...it.rel.slice(0, -1)); const last = it.rel.at(-1);
      if (it.dir) { await this.fs.mkdir(join(dir, last)); continue; }
      const n = await this.resolve(j, async (x) => !!(await this.fs.stat(join(dir, x))), last); if (n === null) { this.tick(j, it.size); continue; }
      const self = this; const src = fs.createReadStream(it.src, { highWaterMark: 256 << 10 });
      await this.fs.write(join(dir, n), { size: it.size, mtime: it.mtime }, (async function* () { for await (const b of src) { self.tick(j, b.length); yield b; } })());
    }
  }
  async down(j) {
    const items = []; const sep = this.fs.sep; const walk = async (e, p, rel) => {
      if (j.cancelled) throw new Error('Abgebrochen');
      if (e.dir) { items.push({ dir: true, rel }); for (const c of await this.fs.list(p)) await walk(c, p + (p.endsWith(sep) ? '' : sep) + c.name, [...rel, safeName(c.name)]); } else { items.push({ p, rel, size: e.size, mtime: e.mtime }); j.total += e.size; }
    };
    for (const e of j.files) await walk(e, e.path, [safeName(e.name)]);
    for (const it of items) {
      j.name = it.rel.join('/'); const dir = path.join(j.dir, ...it.rel.slice(0, -1)); const last = it.rel.at(-1);
      if (it.dir) { await fsp.mkdir(path.join(dir, last), { recursive: true }); j.result = j.result || path.join(j.dir, it.rel[0]); continue; }
      const n = await this.resolve(j, (x) => fsp.access(path.join(dir, x)).then(() => true, () => false), last); if (n === null) { this.tick(j, it.size); continue; }
      const dst = path.join(dir, n); const tmp = `${dst}.teil`; const h = await fsp.open(tmp, 'w');
      try { await this.fs.read(it.p, async (b) => { this.tick(j, b.length); await h.writeFile(b); }); await h.close(); } catch (e) { await h.close().catch(() => {}); await fsp.rm(tmp, { force: true }); throw e; }
      if (it.mtime) await fsp.utimes(tmp, it.mtime / 1000, it.mtime / 1000).catch(() => {});
      await fsp.rename(tmp, dst); j.result = j.result || (it.rel.length > 1 ? path.join(j.dir, it.rel[0]) : dst);
    }
  }
}
module.exports = { Transfers, safeName };
