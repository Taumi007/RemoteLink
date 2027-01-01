'use strict';
// Gemeinsame Aufnahme zweier Geräte: fragen, Uhren abgleichen, gleichzeitig beginnen, beenden und die
// Dateien danach auf eines der Geräte bringen. Jedes Gerät nimmt nur sich selbst auf, und nur das, was
// dort ausgewählt ist. Reißt die Verbindung ab, läuft die Aufnahme auf beiden Seiten weiter.
const { randomUUID } = require('crypto'); const record = require('./record');
const WHAT = ['screen', 'sound', 'mic', 'cam']; const pick = (o) => Object.fromEntries(WHAT.map((k) => [k, !!(o && o[k])])); const any = (o) => WHAT.some((k) => o[k]); const str = (s, n = 300) => String(s ?? '').slice(0, n);
const plan = (p) => ({ fps: p && p.fps === 60 ? 60 : 30, height: p && [1080, 1440].includes(p.height) ? p.height : 0, a: pick(p && p.a), b: pick(p && p.b), to: p && ['a', 'b'].includes(p.to) ? p.to : '' });
const LOST = 10 * 60000;

class Duo {
  // send: Nachricht an die andere Seite, changed: Anzeige, move: Dateien holen oder bringen (nur beim Steuernden)
  constructor({ send, changed, move }) { Object.assign(this, { send, changed, move }); this.reset(); }
  reset() { clearTimeout(this.timer); clearTimeout(this.lost); this.st = ''; this.rid = ''; this.plan = null; this.first = false; this.mine = null; this.peer = null; this.ready = false; this.theirs = false; this.samples = []; this.since = 0; this.text = ''; this.part = 0; }
  get busy() { return !['', 'done'].includes(this.st); }
  view() { return { st: this.st, plan: this.plan, first: this.first, since: this.since, text: this.text, part: this.part, mine: this.mine, peer: this.peer && { files: this.peer.files, notes: this.peer.notes }, mover: !!this.move, shown: record.status().shown }; }
  set(st) { if (st) this.st = st; this.changed(this.view()); }
  say(m) { try { this.send({ ...m, rid: this.rid }); return true; } catch { return false; } }
  own() { return this.plan[this.first ? 'a' : 'b']; }
  late(ms, text) { clearTimeout(this.timer); this.timer = setTimeout(() => this.cancel(text), ms); }

  ask(p, display) {
    if (this.busy) throw new Error('Es läuft schon eine Aufnahme.'); if (record.active()) throw new Error('Auf diesem Gerät läuft schon eine Aufnahme.'); const q = plan(p); if (!any(q.a) && !any(q.b)) throw new Error('Wähle aus, was aufgenommen werden soll.');
    this.reset(); this.first = true; this.rid = randomUUID(); this.plan = q; this.display = str(display, 40); this.send({ k: 'ask', rid: this.rid, plan: q }); this.late(120000, 'Keine Antwort von der anderen Seite.'); this.set('ask');
  }
  // Wer gefragt wird, entscheidet selbst, was bei ihm aufgenommen wird
  async accept(what, display) { if (this.st !== 'asked') return; this.plan.b = Object.fromEntries(WHAT.map((k) => [k, this.plan.b[k] && !!(what && what[k])])); this.display = str(display, 40); this.say({ k: 'yes', b: this.plan.b }); await this.prepare(); }
  async prepare() {
    this.set('prep'); this.late(50000, 'Die andere Seite wurde nicht rechtzeitig bereit.'); const rid = this.rid;
    if (any(this.own())) { try { await record.prepare({ ...this.own(), fps: this.plan.fps, height: this.plan.height, display: this.display }); } catch (e) { if (this.rid === rid && this.st === 'prep') this.cancel(e.message); return; } if (this.rid !== rid || this.st !== 'prep') { if (this.rid !== rid || !this.busy) await record.stop(); return; } }
    this.ready = true; this.say({ k: 'ready' }); this.go();
  }
  // Beide bereit: Uhren vergleichen. Die schnellste Antwort hat den kleinsten Fehler.
  go() { if (!this.first || !this.ready || !this.theirs || this.st !== 'prep' || this.samples.started) return; this.samples.started = true; for (let i = 0; i < 9; i++) setTimeout(() => { if (this.st === 'prep') this.say({ k: 'clock', a: Date.now() }); }, i * 60); setTimeout(() => this.launch(), 1000); }
  launch() {
    if (this.st !== 'prep') return; if (!this.samples.length) { this.cancel('Die Verbindung ist zu langsam, um gleichzeitig zu beginnen.'); return; } const best = this.samples.sort((x, y) => x.rtt - y.rtt)[0]; this.offset = best.off; this.rtt = best.rtt;
    const at = Date.now() + 1500; if (!this.say({ k: 'go', at: at + best.off })) { this.cancel('Die Verbindung ist gerade unterbrochen.'); return; } this.run(at);
  }
  run(at) {
    clearTimeout(this.timer); this.since = at; try { if (any(this.own())) { record.begin(at); const rid = this.rid; record.ended().then((r) => { if (this.rid === rid) this.over(r); }); } } catch (e) { this.cancel(e.message); return; } this.set('run');
  }
  // Beenden, von welcher Seite auch immer
  async stop() { if (this.st !== 'run') { if (this.busy && this.st !== 'end' && this.st !== 'move') this.cancel('Abgebrochen.'); return; } this.say({ k: 'stop' }); await this.finish(); }
  async finish() { if (this.st !== 'run') return; this.set('end'); if (any(this.own())) await record.stop(); else this.over({ files: [], notes: [], dir: record.dir() }); }
  over(r) { this.mine = { files: r.files, notes: r.notes, dir: r.dir }; if (this.st === 'run') this.say({ k: 'stop' }); this.st = 'end'; this.report(); clearTimeout(this.timer); if (!this.peer) this.timer = setTimeout(() => { if (this.st === 'end' && !this.peer) { this.peer = { files: [], notes: ['Von der anderen Seite kam keine Rückmeldung. Ihre Aufnahme liegt dort im Ordner „Videos“, „RemoteLink“.'] }; this.settle(); } }, 60000); this.settle(); }
  report() { return this.say({ k: 'done', files: this.mine.files, notes: this.mine.notes, dir: this.mine.dir }); }
  async settle() {
    if (this.st !== 'end' || !this.mine || !this.peer) { this.set(); return; } clearTimeout(this.timer); clearTimeout(this.lost); const to = this.plan.to; const here = to && (to === 'a') === this.first; const list = here ? this.peer.files : this.mine.files;
    if (!to || !list.length) { this.set('done'); return; } this.set('move'); if (!this.move) return; // Der Steuernde überträgt, diese Seite wartet auf das Ergebnis
    const rid = this.rid; const r = await this.move(here, list, here ? this.mine.dir : this.peer.dir, (p) => { if (this.rid !== rid || p === this.part) return; this.part = p; this.say({ k: 'part', part: p }); this.set(); }).then(() => '', (e) => e.message); if (this.rid !== rid) return; this.text = r ? `Die Übertragung hat nicht geklappt: ${r} Die Aufnahmen sind auf beiden Geräten noch da.` : ''; this.say({ k: 'moved', text: this.text }); this.set('done');
  }
  cancel(text) { if (!this.busy) return; const live = this.st === 'run' || this.st === 'end'; if (live) { this.stop(); return; } this.say({ k: 'no', text: str(text) }); this.drop(text); }
  // Knopf „Ablehnen“ oder „Abbrechen“
  quit() { if (!['ask', 'asked', 'prep'].includes(this.st)) return; this.say({ k: 'no', text: this.st === 'asked' ? 'Die andere Seite hat abgelehnt.' : 'Die andere Seite hat abgebrochen.' }); this.drop(''); }
  drop(text) { const rec = this.st === 'prep' && any(this.own()); this.reset(); this.text = str(text); if (rec) record.stop().catch(() => {}); this.set(); }
  close() { if (this.st !== 'done') return; this.reset(); this.set(); }

  on(m) {
    if (!m || typeof m !== 'object') return; const k = m.k;
    if (k === 'ask') { if (this.busy || record.active()) { try { this.send({ k: 'no', rid: m.rid, text: 'Dort läuft gerade schon eine Aufnahme.' }); } catch { /* weg */ } return; } this.reset(); this.rid = str(m.rid, 60); this.plan = plan(m.plan); this.late(120000, 'Keine Antwort von der anderen Seite.'); this.set('asked'); return; }
    if (k === 'no' && !m.rid && this.st === 'ask') { this.drop(m.text); return; }
    if (m.rid !== this.rid || !this.rid) { if (k === 'sync') try { this.send({ k: 'gone', rid: m.rid }); } catch { /* weg */ } return; }
    if (k === 'yes' && this.st === 'ask') { const b = pick(m.b); this.plan.b = Object.fromEntries(WHAT.map((x) => [x, this.plan.b[x] && b[x]])); if (!any(this.plan.a) && !any(this.plan.b)) { this.cancel('Es bleibt nichts zum Aufnehmen übrig.'); return; } this.prepare(); } else if (k === 'no' && ['ask', 'asked', 'prep'].includes(this.st)) this.drop(m.text || 'Die andere Seite hat abgelehnt.');
    else if (k === 'ready') { this.theirs = true; this.go(); } else if (k === 'clock') this.say({ k: 'time', a: m.a, b: Date.now() }); else if (k === 'time' && this.st === 'prep' && Number.isFinite(m.a) && Number.isFinite(m.b)) { const rtt = Date.now() - m.a; if (rtt >= 0 && rtt < 5000) this.samples.push({ rtt, off: m.b - m.a - rtt / 2 }); } else if (k === 'go' && this.st === 'prep' && !this.first && Math.abs(m.at - Date.now()) < 20000) this.run(Number(m.at));
    else if (k === 'stop') this.finish(); else if (k === 'done' || k === 'gone') {
      if (this.peer || !['run', 'end'].includes(this.st)) return; const l = (x) => (Array.isArray(x) ? x : []); this.peer = k === 'gone' ? { files: [], notes: ['Die andere Seite hat die Verbindung zur Aufnahme verloren. Was dort entstanden ist, liegt im Ordner „Videos“, „RemoteLink“.'], dir: '' } : { files: l(m.files).slice(0, 4).map((f) => ({ name: str(f.name), path: str(f.path, 1000), size: Number(f.size) || 0 })), notes: l(m.notes).slice(0, 10).map((x) => str(x)), dir: str(m.dir, 1000) };
      if (this.st === 'run') this.finish(); else this.settle();
    } else if (k === 'sync') { if (!m.re) this.say({ k: 'sync', re: true }); clearTimeout(this.lost); if (this.mine) this.report(); } else if (k === 'part' && this.st === 'move' && !this.move) { this.part = Math.min(100, Number(m.part) || 0); this.set(); } else if (k === 'moved' && this.st === 'move' && !this.move) { this.text = str(m.text); this.set('done'); }
  }
  // Verbindung weg oder wieder da. Ohne Verbindung endet die Aufnahme nach zehn Minuten von selbst.
  link(up) {
    clearTimeout(this.lost); if (!this.busy) return; if (up) { this.say({ k: 'sync' }); return; } if (['ask', 'asked', 'prep'].includes(this.st)) { this.drop('Die Verbindung ist abgerissen.'); return; } if (this.st === 'move' && !this.move) { this.text = 'Die Verbindung ist abgerissen, bevor alles übertragen war. Die Aufnahmen sind auf beiden Geräten noch da.'; this.set('done'); return; }
    this.lost = setTimeout(() => { if (this.st === 'run') this.finish(); }, LOST);
  }
}
module.exports = { Duo };
