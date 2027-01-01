// Gemeinsam aufnehmen: Auswahl, Frage an die andere Seite, laufende Aufnahme und Ergebnis.
// Dieselbe Anzeige für die Sitzung und für das Fenster am gesteuerten PC.
import { el, size, toast } from './dom.js';
const NAMES = { screen: 'Bildschirm', sound: 'Ton des Geräts', mic: 'Mikrofon', cam: 'Webcam' }; const KEYS = Object.keys(NAMES);
const clock = (ms) => { const n = Math.max(0, Math.floor(ms / 1000)); const z = (x) => String(x).padStart(2, '0'); return `${n >= 3600 ? `${Math.floor(n / 3600)}:` : ''}${z(Math.floor(n / 60) % 60)}:${z(n % 60)}`; };
const sel = (list, v) => { const s = el('select', {}, ...list.map(([k, t]) => el('option', { value: k }, t))); s.value = v; return s; }; const check = (t, v) => { const i = el('input', { type: 'checkbox', checked: v }); return { i, box: el('label', { class: 'c' }, i, el('span', {}, t)) }; };
export class RecBox {
  // call(was, …): Befehl an die App, there: so heißt die andere Seite hier, box: Platz für die Anzeige
  constructor({ box, call, there }) { Object.assign(this, { box, call, there }); this.v = { st: '' }; this.fail = (e) => toast(e.message, 8000); setInterval(() => { if (this.t && this.v.st === 'run') this.t.textContent = clock(Date.now() - this.v.since); }, 500); }
  get busy() { return !!this.v.st && this.v.st !== 'done'; }
  async screens() { const l = await this.call('displays').catch(() => []); const s = sel(l.map((d) => [d.id, d.name]), l.find((d) => d.main)?.id); return { s, box: l.length > 1 ? el('label', { class: 'f' }, el('span', {}, 'Dieser Monitor wird aufgenommen'), s) : null }; }
  async open() {
    if (this.busy || document.querySelector('#recd')) return; const disp = await this.screens(); const who = sel([['both', 'Jeder seinen Bildschirm'], ['there', `Nur der Bildschirm: ${this.there}`], ['here', 'Nur der Bildschirm: hier']], 'both'); const snd = check('Ton der Geräte (Spielton)', true); const mic = check('Beide Mikrofone, jedes auf einer eigenen Spur', true); const cam = check('Webcams, als eigene Dateien', false);
    const fps = sel([['60', '60 Bilder/s'], ['30', '30 Bilder/s']], '60'); const hgt = sel([['0', 'Volle Auflösung'], ['1440', 'Höchstens 1440p'], ['1080', 'Höchstens 1080p']], '0'); const to = sel([['a', 'Alles auf dieses Gerät'], ['b', `Alles auf das andere Gerät`], ['', 'Jeder behält seine']], 'a');
    const d = el('dialog', { id: 'recd' }, el('form', { method: 'dialog' }, el('h1', {}, 'Gemeinsam aufnehmen'), el('p', { class: 'dim' }, 'Jedes Gerät nimmt sich selbst in voller Qualität auf. Beide beginnen gleichzeitig, sobald die andere Seite zustimmt.'), el('label', { class: 'f' }, el('span', {}, 'Bildschirm'), who), disp.box, snd.box, mic.box, cam.box,
      el('div', { class: 'row' }, fps, hgt), el('label', { class: 'f' }, el('span', {}, 'Nach der Aufnahme'), to), el('p', { class: 'dim' }, 'Rechne bei 1080p und 60 Bildern mit rund 22 GB je Stunde und Gerät, bei mehr Auflösung mit mehr.'), el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { value: 'x', class: 'flat' }, 'Abbrechen'), el('button', { value: 'ok', class: 'pri' }, 'Anfragen'))));
    document.body.append(d); d.addEventListener('close', () => { d.remove(); if (d.returnValue !== 'ok') return; const side = (me) => { const s = who.value === 'both' || who.value === me; return { screen: s, sound: s && snd.i.checked, mic: mic.i.checked, cam: cam.i.checked }; }; this.call('ask', { fps: Number(fps.value), height: Number(hgt.value), a: side('here'), b: side('there'), to: to.value }, disp.s.value).catch(this.fail); }); d.showModal();
  }
  set(v) { const old = this.v.st; this.v = v; if (v.st === 'asked' && old === 'asked') return; this.draw(); if (!v.st && v.text && old) toast(v.text, 9000); }
  async draw() {
    const { st, plan, first, part, text } = this.v; const b = this.box; b.hidden = !st; if (!st) { b.replaceChildren(); return; } const end = (t, c, cls = '') => el('button', { class: cls, onclick: () => this.call(c).catch(this.fail) }, t); const row = (...k) => el('div', { class: 'row' }, ...k); const say = (t) => el('span', { class: 'grow' }, t);
    if (st === 'asked') {
      const disp = plan.b.screen ? await this.screens() : { s: { value: '' }, box: null }; if (this.v.st !== 'asked') return; const own = KEYS.filter((k) => plan.b[k]).map((k) => [k, check(NAMES[k], true)]);
      b.replaceChildren(el('b', {}, 'Die andere Seite möchte gemeinsam aufnehmen'), el('div', {}, own.length ? 'Auf diesem Gerät wird aufgenommen:' : 'Auf diesem Gerät wird nichts aufgenommen.'), ...own.map(([, c]) => c.box), disp.box || '', el('div', { class: 'dim' }, plan.to === 'a' && own.length ? 'Danach geht deine Aufnahme an das andere Gerät.' : plan.to === 'b' ? 'Danach kommen alle Aufnahmen auf dieses Gerät.' : 'Jeder behält seine Aufnahme.'), row(el('button', { class: 'pri', onclick: () => this.call('accept', Object.fromEntries(own.map(([k, c]) => [k, c.i.checked])), disp.s.value).catch(this.fail) }, 'Aufnehmen'), end('Ablehnen', 'cancel'))); return;
    }
    if (st === 'run') { this.t = el('b', {}, clock(Date.now() - this.v.since)); b.replaceChildren(row(el('span', { class: 'rec', title: 'Aufnahme läuft' }), el('span', {}, 'Aufnahme'), this.t, el('span', { class: 'grow' }), end('Beenden', 'stop', 'danger'))); return; }
    if (st === 'done') {
      const { mine, peer } = this.v; const here = mine?.files || []; const there = peer?.files || []; const moved = plan.to && !text; const all = moved ? ((plan.to === 'a') === first ? [...here, ...there] : []) : here; const notes = [...(mine?.notes || []), ...(peer?.notes || []).map((n) => `Anderes Gerät: ${n}`), text].filter(Boolean);
      b.replaceChildren(el('b', {}, 'Aufnahme fertig'), ...all.map((f) => el('div', { class: 'sub' }, `${f.name}, ${size(f.size)}`)), moved && !all.length ? el('div', {}, 'Alles liegt auf dem anderen Gerät, deine Aufnahme zusätzlich hier.') : !all.length ? el('div', {}, 'Auf diesem Gerät ist keine Datei entstanden.') : '', ...notes.map((n) => el('div', { class: 'sub warn' }, n)), row(here.length || all.length ? el('button', { class: 'pri', onclick: () => this.call('folder').catch(this.fail) }, 'Ordner öffnen') : '', end('Schließen', 'close'))); return;
    }
    b.replaceChildren(row(say({ ask: 'Warte auf Zustimmung am anderen Gerät …', prep: 'Aufnahme wird vorbereitet …', end: 'Aufnahme wird fertiggestellt …', move: `Aufnahmen werden übertragen: ${part} %` }[st] || ''), ['ask', 'prep'].includes(st) ? end('Abbrechen', 'cancel') : ''));
  }
}
