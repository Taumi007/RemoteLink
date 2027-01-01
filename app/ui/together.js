// Gemeinsam am anderen PC: Chat, Sprechen, Zeigen und Zeichnen.
import { $, el, toast } from './dom.js'; import { chatBox } from './chatlog.js'; import { Talk } from './talk.js'; import { Marks, COLORS } from './marks.js';
export class Together {
  // view: Fläche des entfernten Bildes, monitor: gerade gezeigter Monitor, focus: zurück zur Steuerung, sound: laufender Ton
  constructor({ call, chanSend, chanClose, view, monitor, focus, sound, menu }) {
    Object.assign(this, { call, chanSend, chanClose, monitor, focus, sound, menu }); this.state = ''; this.mine = false; this.talk = null; this.tool = ''; this.col = 0; this.keep = false; this.n = 0; this.q = []; this.unread = 0; this.fail = (e) => toast(e.message);
    this.marks = new Marks($('#draw'), { rect: () => { const a = $('#draw').getBoundingClientRect(); const b = view(); return b ? { x: b.left - a.left, y: b.top - a.top, w: b.width, h: b.height } : { x: 0, y: 0, w: 1, h: 1 }; } });
    this.chat = chatBox({ mine: false, hint: 'Nachricht an den anderen PC', send: (t) => call('chat', t).catch((e) => { this.fail(e); return false; }) });
    $('#chatw').append(el('div', { class: 'row' }, el('h2', { class: 'grow' }, 'Chat'), el('button', { class: 'flat', onclick: () => this.showChat(false) }, 'Schließen')), this.chat.box); this.pointer(); $('#us').onclick = () => this.open();
    setInterval(() => { const s = this.sound(); if (s) s.duck(!!this.talk?.speaking); }, 100);
  }
  set(on) { this.can = !!on; $('#us').hidden = !on; if (!on) { this.pick(''); this.hang(); this.state = ''; this.drawCall(); } }
  open() {
    this.menu($('#us'), [{ t: 'Chat', on: !$('#chatw').hidden, f: () => this.showChat($('#chatw').hidden) }, this.state ? { t: this.state === 'in' ? 'Anruf abbrechen' : 'Auflegen', f: () => this.ring(false) } : { t: 'Sprechen', f: () => this.ring(true) }, '-', { t: 'Mit der Maus zeigen', on: this.tool === 'point', f: () => this.pick(this.tool === 'point' ? '' : 'point') }, { t: 'Auf dem Bildschirm zeichnen', on: this.tool === 'line', f: () => this.pick(this.tool === 'line' ? '' : 'line') }]);
  }
  // --- Chat ---
  showChat(v) { $('#chatw').hidden = !v; if (v) { this.unread = 0; this.badge(); this.chat.bottom(); this.chat.focus(); } else this.focus(); }
  badge() { $('#us').replaceChildren('Gemeinsam', this.unread ? el('span', { class: 'dotn', title: `${this.unread} neu` }) : ''); }
  message(m) { this.chat.add(m); if (m.here && $('#chatw').hidden) { this.unread++; this.badge(); toast(`Nachricht vom anderen PC: ${m.text.slice(0, 200)}`, 8000); } }
  // --- Gespräch. Den Ton übernimmt das Fenster, in dem angerufen oder angenommen wurde. ---
  ring(on) { this.mine = on; this.call('call', on).catch((e) => { this.mine = false; this.fail(e); }); }
  onCall({ state }) { this.state = state; if (state === 'on' && this.mine && !this.talk) this.begin(); if (!state) { this.hang(); this.mine = false; } this.drawCall(); }
  begin() {
    const id = `s${crypto.randomUUID()}`; this.vid = id; const t = new Talk({ send: (d) => { if (this.up) this.chanSend(id, d); }, note: (x) => toast(x, 9000) }); this.talk = t; this.up = false; window.talk = t; t.start().catch((e) => toast(`Gespräch: ${e.message}`)); this.call('voice-open', id).catch(this.fail);
  }
  hang() { if (!this.talk) return; this.talk.stop(); this.talk = null; this.chanClose(this.vid); this.vid = ''; this.up = false; }
  event(ev, d) { if (ev === 'open') this.up = true; else if (ev === 'data') this.talk?.push(d); else if (ev === 'fail') { toast(`Gespräch: ${d.message}`); this.ring(false); } else if (ev === 'close' && this.talk) this.ring(false); }
  drawCall() {
    const w = $('#callw'); const s = this.state; w.hidden = !s; if (!s) return; const end = (t) => el('button', { class: 'danger', onclick: () => this.ring(false) }, t); const m = this.talk?.muted;
    w.replaceChildren(...(s === 'in' ? [el('span', {}, 'Warte auf Antwort am anderen PC …'), end('Abbrechen')] : s === 'out' ? [el('b', {}, 'Der andere PC ruft an'), el('button', { class: 'pri', onclick: () => this.ring(true) }, 'Annehmen'), end('Ablehnen')] : [el('span', { class: 'ok' }, 'Gespräch läuft'), this.talk && el('button', { 'aria-pressed': !!m, onclick: () => { this.talk.muted = !m; this.drawCall(); } }, m ? 'Ton an' : 'Stumm'), end('Auflegen')].filter(Boolean)));
  }
  // --- Zeigen und Zeichnen ---
  pick(t) {
    this.tool = t; const c = $('#draw'); c.hidden = !t && !this.marks.count; c.classList.toggle('on', !!t); $('#tools').hidden = !t; if (!t) { this.focus(); return; } c.hidden = false;
    const b = (k, x) => el('button', { 'aria-pressed': this.tool === k, onclick: () => this.pick(k) }, x); const stay = el('input', { type: 'checkbox', checked: this.keep }); stay.onchange = () => { this.keep = stay.checked; };
    $('#tools').replaceChildren(b('point', 'Zeigen'), b('line', 'Zeichnen'), ...COLORS.map((k, i) => el('button', { class: 'col', style: `background:${k}`, 'aria-pressed': this.col === i, 'aria-label': `Farbe ${i + 1}`, onclick: () => { this.col = i; this.pick(this.tool); } })), el('label', { class: 'c', title: 'Sonst verblassen Striche nach ein paar Sekunden' }, stay, el('span', {}, 'Stehen lassen')), el('button', { onclick: () => this.clear() }, 'Löschen'), el('button', { class: 'pri', onclick: () => this.pick('') }, 'Fertig'));
  }
  clear() { this.q = []; this.marks.add({ kind: 'clear' }); this.out({ kind: 'clear' }); }
  out(d) { this.call('draw', { monitor: this.monitor(), ...d }).catch((e) => { if (performance.now() - (this.said || -1e5) > 8000) { this.said = performance.now(); this.fail(e); } }); }
  flush() { clearTimeout(this.ft); this.ft = 0; if (!this.q.length) return; const pts = this.q.splice(0); this.out({ kind: this.tool === 'point' ? 'point' : 'line', n: this.n, col: this.col, keep: this.keep, pts: this.tool === 'point' ? pts.slice(-1) : pts.slice(0, 500) }); }
  pointer() {
    const c = $('#draw'); let down = false; const at = (e) => { const r = this.marks.rect(); const a = c.getBoundingClientRect(); const f = (v) => Math.round(v * 10000); return [f((e.clientX - a.left - r.x) / r.w), f((e.clientY - a.top - r.y) / r.h)]; };
    const ok = ([x, y]) => x >= 0 && y >= 0 && x <= 10000 && y <= 10000; const add = (p) => { if (!ok(p)) return; this.q.push(p); this.marks.add({ kind: this.tool, n: this.n, col: this.col, keep: this.keep, pts: [p] }); if (!this.ft) this.ft = setTimeout(() => this.flush(), 30); };
    c.addEventListener('pointerdown', (e) => { if (e.button) return; c.setPointerCapture(e.pointerId); down = true; if (this.tool === 'line') { this.flush(); this.n++; } add(at(e)); });
    c.addEventListener('pointermove', (e) => { if (this.tool === 'point') add(at(e)); else if (down) for (const x of e.getCoalescedEvents?.() || [e]) add(at(x)); }); const up = () => { down = false; this.flush(); }; c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up); c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => { if (this.tool && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.pick(''); } }, true); this.marks.empty = () => { if (!this.tool) c.hidden = true; };
  }
}
