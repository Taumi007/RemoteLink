import { MacVideo, throttle } from './macvideo.js'; import { hookVideo, codecs, H264 } from './video.js'; import { hookCursor } from './cursor.js';
import { tvList, soundSelect, linkRow, wideBox } from './tv.js';
import RFB from './novnc/core/rfb.js';
import { Game, Bench, mask, panel, report, inputText } from './game.js'; import { tight, setting, quant } from './gamestat.js'; import { resolve, form, diff, editProfile, current } from './profile.js';
import { Sound } from './sound.js'; import { Together } from './together.js'; import { suggest } from './password.js';
import { $, el, toast, size } from './dom.js';
import { mapKey, macKeys, charKeysym, scancode, Wheel } from './keymap.js';
const { call, on, chanSend, chanClose, pathOf } = window.api;
let I; let rfb = null; let chan = null; let monitors = []; let monitor = ''; let tries = 0; let retryT; let ended = false; let ready = false;
const isMac = () => I.conn.type === 'mac'; const opt = (o) => { Object.assign(I.conn, o); return call('options', o).catch((e) => toast(e.message)); };
const fail = (e) => toast(e.message);

// --- Kanal: verbindet noVNC mit dem Socket im Hauptprozess ---
let mac = null; let macKey = ''; let macSaid = ''; throttle(RFB);
class Chan {
  constructor() { this.id = crypto.randomUUID(); this.readyState = 'connecting'; this.binaryType = 'arraybuffer'; this.protocol = ''; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null; }
  send(d) { if (this.readyState === 'open') chanSend(this.id, d.slice()); }
  close() { if (this.readyState !== 'closed') { this.readyState = 'closed'; chanClose(this.id); } }
}
on('chan', (id, ev, d) => {
  if (us.cid && id === us.cid) { us.camEvent(ev, d); return; }
  if (us.vid && us.vid === id) { us.event(ev, d); return; }
  if (sound && sound.id === id) { sound.event(ev, d); return; }
  if (game && game.id === id) { game.event(ev, d); return; } if (bench && bench.id === id) { bench.event(ev, d); return; }
  if (mac && mac.id === id) { mac.event(ev, d); return; }
  const c = chan; if (!c || c.id !== id) return;
  if (ev === 'open') { c.readyState = 'open'; c.onopen(); } else if (ev === 'data') c.onmessage({ data: d }); else { c.readyState = 'closed'; if (ev === 'fail') c.error = d; if (c.onclose) c.onclose({}); }
});

// Nur zusehen: selbst so eingestellt oder am anderen PC so festgelegt
const noTouch = () => !!I.conn.viewOnly || !!(I.rights && !I.rights.control);
function setRights(r, tell) {
  const old = I.rights; I.rights = r; if (rfb) rfb.viewOnly = noTouch(); $('#fbtn').hidden = !I.hasFiles || !!(r && !r.files); if ($('#fbtn').hidden && !$('#files').hidden) toggleFiles(false);
  if (tell && old && r) { const w = [['control', 'Bedienen'], ['files', 'Dateien'], ['clip', 'die Zwischenablage']]; const t = (on) => w.filter(([k]) => r[k] === on && old[k] !== on).map((x) => x[1]).join(', '); const a = t(false); const b = t(true); if (a) toast(`Am anderen PC wurde dir abgeschaltet: ${a}.`, 8000); else if (b) toast(`Am anderen PC wurde dir erlaubt: ${b}.`, 8000); } playFit();
}
// Neustart auf Wunsch: geduldig und ohne lange Pausen wieder verbinden
let offUntil = 0; async function shutdown() { if (await call('shutdown')) { offUntil = Date.now() + 60000; toast('Der andere PC fährt gleich herunter.', 9000); } }
let bootUntil = 0; let bootDown = false; let kicked = null; async function restart(safe) { if (await call('restart', safe)) { bootUntil = Date.now() + 15 * 60000; toast('Der andere PC startet gleich neu. RemoteLink verbindet sich dann von selbst wieder.', 9000); } }
// --- Verbindung ---
function overlay(title, text, ...btns) { const o = $('#over'); o.hidden = !title; if (title) $('#obox').replaceChildren(el('h2', {}, title), text ? el('p', { class: 'sel' }, text) : '', btns.length ? el('div', { class: 'row wrap' }, ...btns) : ''); }
const closeBtn = () => el('button', { onclick: () => window.close() }, 'Schließen');
// Rückwärts zählen und dabei nur die Zeile ändern; das Feld selbst bleibt über alle Versuche stehen
function waitRetry(title, text, sec, again) {
  let line = $('#obox .count');
  if (line) { const p = $('#obox p'); if (p.textContent !== text) p.textContent = text; } else { overlay(title, text, again, closeBtn()); line = el('div', { class: 'count dim' }); $('#obox p').after(line); }
  const end = Date.now() + sec * 1000; clearInterval(retryT);
  const tick = () => { const s = Math.ceil((end - Date.now()) / 1000); line.textContent = s > 0 ? `Neuer Versuch in ${s} s` : 'Neuer Versuch läuft …'; if (s <= 0) connect(); };
  tick(); retryT = setInterval(tick, 250);
}
function connect() {
  clearInterval(retryT); ready = false; let authFail = null;
  if (tries === 0) overlay(I.ask ? 'Anfrage wird gesendet …' : 'Verbindung wird aufgebaut …', I.conn.name || I.conn.host);
  const c = new Chan(); chan = c;
  const creds = I.credentials ? { ...I.credentials } : {};
  const r = new RFB($('#screen'), c, { shared: true, credentials: creds }); rfb = r;
  r.background = '#0b0c0e'; r.showDotCursor = true; r.qualityLevel = I.conn.quality ?? 7; r.compressionLevel = 2; r.viewOnly = noTouch(); hookView(r); hookKeys(r); hookInput(r); if (I.own) vid = hookVideo(r, () => { noVideo |= vid.stats.codec || 3; sendVideo(); if (noVideo & H264) toast('Dieses Gerät kommt mit dem Video nicht zurecht, es geht mit Einzelbildern weiter.'); });
  r.addEventListener('connect', () => { ready = true; if (bootDown) { bootDown = false; bootUntil = 0; } applyPic(); playSound(true); tries = 0; overlay(); r.focus(); applyView(); if (!I.own) call('clip-sync').catch(() => {}); });
  r.addEventListener('credentialsrequired', async () => { const pw = await ask('Passwort', `Passwort für ${I.conn.name || I.conn.host}`, '', true); if (pw === null) { ended = true; window.close(); return; } I.credentials = { ...I.credentials, password: pw.value }; await call('password', pw.value, pw.remember); if (rfb === r) r.sendCredentials(I.credentials); });
  r.addEventListener('securityfailure', (e) => { authFail = e.detail.reason || 'Benutzername oder Passwort ist falsch.'; });
  r.addEventListener('serververification', async (e) => { const fp = [...new Uint8Array(await crypto.subtle.digest('SHA-256', e.detail.publickey))].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('-'); const b = el('button', { class: 'pri' }, 'Vertrauen und verbinden'); b.onclick = () => { overlay('Verbindung wird aufgebaut …'); r.approveServer(); }; overlay('Server bestätigen', `Fingerabdruck: ${fp}`, b, closeBtn()); });
  r.addEventListener('clipboard', (e) => { if (!I.own) call('clip-from-vnc', e.detail.text); });
  r.addEventListener('disconnect', () => {
    if (rfb !== r) return; rfb = null; if (mac) mac.stop(); if (game) { const g = game; game = null; g.stop(); } if (bench) bench.event('close'); if (sound) { sound.stop(); sound = null; drawSound(); } clearTimeout(soundT); const err = c.error; if (ended) return;
    const again = el('button', { class: 'pri', onclick: () => { tries = 0; connect(); } }, 'Erneut verbinden');
    if (authFail || (err && ['auth', 'blocked', 'mitm'].includes(err.code))) { const p = el('button', { class: 'pri', onclick: async () => { const x = await ask('Passwort', 'Passwort neu eingeben', '', true); if (!x) return; if (I.credentials) I.credentials.password = x.value; await call('password', x.value, x.remember); tries = 0; connect(); } }, 'Passwort neu eingeben'); overlay('Anmeldung nicht möglich', authFail ? `Der Server hat die Anmeldung abgelehnt (${authFail}).` : err.message, p, closeBtn()); return; }
    if (err && err.code === 'key') { overlay('Dieser PC weist sich anders aus als bisher', 'Das ist normal, wenn RemoteLink dort neu eingerichtet wurde oder die Adresse jetzt zu einem anderen deiner PCs gehört. Sonst könnte sich jemand im Netz dafür ausgeben. Dein Passwort wurde noch nicht gesendet.', el('button', { class: 'pri', onclick: () => window.close() }, 'Abbrechen'), el('button', { onclick: async () => { await call('trust-key'); tries = 0; connect(); } }, 'Trotzdem vertrauen')); return; }
    if (err && err.code === 'ssh') { overlay('Keine verschlüsselte Verbindung', `${err.message}\n\nOhne SSH ist bei Apples Bildschirmfreigabe nur die Anmeldung geschützt, nicht das Bild.`, again, err.auth && el('button', { onclick: async () => { const x = await ask('Passwort', 'Passwort neu eingeben', '', true); if (!x) return; if (I.credentials) I.credentials.password = x.value; await call('password', x.value, x.remember); tries = 0; connect(); } }, 'Passwort neu eingeben'), el('button', { onclick: async () => { await call('plain-vnc'); tries = 0; connect(); } }, 'Diesmal unverschlüsselt'), closeBtn()); return; }
    if (err && ['session', 'denied', 'busy', 'noask'].includes(err.code)) { again.textContent = 'Erneut anfragen'; overlay(err.code === 'session' ? 'Erlaubnis abgelaufen' : 'Keine Erlaubnis', err.message, again, closeBtn()); return; }
    if (kicked || (err && err.code === 'ended')) { const k = kicked; kicked = null; again.disabled = false; overlay('Sitzung beendet', k ? (k.hard ? `Am anderen PC wurde die Sitzung beendet. Dieses Gerät kommt dort für ${Math.round(k.wait / 60)} Minuten nicht mehr hinein.` : 'Die Sitzung wurde am anderen PC beendet.') : err.message, again, closeBtn()); return; }
    if (offUntil > Date.now()) { offUntil = 0; overlay('Der andere PC wird heruntergefahren', 'Die Verbindung ist beendet.', again, closeBtn()); return; }
    if (bootUntil > Date.now()) { bootDown = true; waitRetry('Der andere PC startet neu', 'Sobald er bereit ist, geht es hier von selbst weiter.', 4, again); return; }
    tries++; const wait = Math.min(15, 2 ** (tries - 1)); waitRetry(ready ? 'Verbindung unterbrochen' : 'Keine Verbindung', err ? err.message : 'Die Gegenstelle hat die Verbindung beendet.', wait, again);
  });
  call('chan-open', c.id, monitor).catch(fail);
}

// --- Ansicht: Monitor-Ausschnitt und Skalierung ---
// Der eigene Server schickt nur den gewählten Monitor. Bei fremden Servern wird ein Ausschnitt gezeigt.
function region(d) {
  if (I.own || !monitor || monitor === '*') return null; const m = monitors.find((x) => x.id === monitor); if (!m || !d.width) return null;
  const x = Math.min(Math.max(0, Math.round(m.x)), d.width - 1); const y = Math.min(Math.max(0, Math.round(m.y)), d.height - 1);
  return { x, y, w: Math.max(1, Math.min(Math.round(m.w), d.width - x)), h: Math.max(1, Math.min(Math.round(m.h), d.height - y)) };
}
function hookView(r) {
  const cursor = hookCursor(r);
  r._updateClip = function clip() {
    const d = this._display; const g = region(d);
    if (!g) { if (d.clipViewport) d.clipViewport = false; else d.viewportChangeSize(); return; }
    if (!d.clipViewport) d.clipViewport = true;
    d.viewportChangeSize(g.w, g.h); d.viewportChangePos(g.x - d._viewportLoc.x, g.y - d._viewportLoc.y);
  };
  r._updateScale = function scale() {
    const d = this._display; const g = region(d) || { w: d.width, h: d.height }; if (!g.w || !g.h) return; const s = $('#scale').value;
    // 100 % heißt: 1 Bildpunkt dort = 1 Bildpunkt hier, auch bei 125 % oder 150 % Windows-Skalierung
    if (s === 'fit') { const b = this._screen.getBoundingClientRect(); this._screen.style.overflow = 'hidden'; d.scale = Math.min(b.width / g.w, b.height / g.h); } else { this._screen.style.overflow = 'auto'; d.scale = Number(s) / window.devicePixelRatio; }
    cursor();
  };
  const orig = r._handleExtendedDesktopSize;
  r._handleExtendedDesktopSize = function eds() {
    const at = this._sock._rQi; const ok = orig.call(this); if (!ok) return ok;
    const q = new DataView(this._sock._rQ.buffer, at); const n = q.getUint8(0); const l = [];
    for (let i = 0; i < n; i++) { const o = 4 + 16 * i; l.push({ id: `s${q.getUint32(o)}`, x: q.getUint16(o + 4), y: q.getUint16(o + 6), w: q.getUint16(o + 8), h: q.getUint16(o + 10) }); }
    if (n > 1) { this._gotScreens = true; setMonitors(l); } else if (this._gotScreens) { this._gotScreens = false; setMonitors([]); }
    return ok;
  };
}
const applyView = () => { if (rfb && ready) { rfb._updateClip(); rfb._updateScale(); if (mac) mac.place(); if (game) game.place(); macVideo(); } };
let dpr = window.devicePixelRatio; window.addEventListener('resize', () => { if (dpr !== window.devicePixelRatio) { dpr = window.devicePixelRatio; applyView(); } });
function setMonitors(l) {
  monitors = l; const s = $('#mon'); const nm = (m, i) => `Monitor ${i + 1} (${Math.round(m.w)}×${Math.round(m.h)}${m.primary ? ', Haupt' : ''})`; const o = l.map((m, i) => el('option', { value: m.id }, nm(m, i)));
  if (I.own) { if (l.length > 1) o.push(el('option', { value: '*' }, 'Alle Monitore')); if (!l.some((m) => m.id === monitor) && !(monitor === '*' && l.length > 1)) monitor = (l.find((m) => m.primary) || l[0])?.id || ''; } else { o.unshift(el('option', { value: '' }, l.length ? 'Alle Monitore' : 'Ganzer Bildschirm')); if (!l.some((m) => m.id === monitor)) monitor = ''; o.push(el('option', { value: '#' }, 'Aufteilen …')); }
  s.replaceChildren(...o); s.value = monitor; s.hidden = I.own && l.length < 2; $('#msep').hidden = s.hidden; $('#neww').hidden = l.length < 2; applyView();
}
function pick(id) { monitor = id; $('#mon').value = id; opt({ monitor: id }); if (I.own && rfb && ready) { const b = new TextEncoder().encode(id); chan.send(new Uint8Array([250, b.length, ...b])); playFit(); playGame(); } applyView(); if (rfb) rfb.focus(); }
$('#mon').onchange = () => { const v = $('#mon').value; if (v === '#') { $('#mon').value = monitor; regions(); } else pick(v); };
// Anteile (0..1) in Bildpunkte umrechnen, sobald die Bildgröße bekannt ist
const frac = (l) => { const d = rfb._display; return l.map((m, i) => ({ id: `m${i}`, x: m.x * d.width, y: m.y * d.height, w: m.w * d.width, h: m.h * d.height })); };
let pending = null; const useFrac = (l) => { if (!rfb || !ready || !rfb._display.width) { pending = l; setTimeout(() => pending && useFrac(pending), 300); return; } pending = null; setMonitors(l.length ? frac(l) : []); };
async function regions() {
  if (!rfb || !ready) return; const d = rfb._display; $('#regi').textContent = `Gesamtbild: ${d.width} × ${d.height}`; const sync = () => { $('#regcl').hidden = $('#regs').value !== 'c'; }; $('#regs').onchange = sync; if (monitors.length) $('#regc').value = monitors.map((m) => [m.x, m.y, m.w, m.h].map(Math.round).join(',')).join('; '); sync();
  if (!(await modal($('#reg')))) return; const v = $('#regs').value; let l = [];
  if (v === 'c') { l = $('#regc').value.split(';').map((p) => p.split(',').map(Number)).filter((p) => p.length === 4 && p.every(Number.isFinite) && p[2] > 0 && p[3] > 0).map(([x, y, w, h]) => ({ x: x / d.width, y: y / d.height, w: w / d.width, h: h / d.height })); if (!l.length) { toast('Die Bereiche konnten nicht gelesen werden.'); return; } } else { const [a, b] = v.split('x').map(Number); if (a * b > 1) for (let y = 0; y < b; y++) for (let x = 0; x < a; x++) l.push({ x: x / a, y: y / b, w: 1 / a, h: 1 / b }); }
  opt({ regions: l }); useFrac(l);
}
$('#scale').onchange = () => { opt({ scale: $('#scale').value }); applyView(); rfb?.focus(); };
$('#neww').onclick = () => { const o = monitors.find((m) => m.id !== monitor); call('new-window', monitor === '*' || monitor === '' ? monitors[0].id : o.id).catch(fail); };

// --- Tastatur ---
function hookKeys(r) {
  r._keyboard.onkeyevent = (ks, code, down, num, caps) => {
    if (I.own && code === 'CapsLock') return; // Großschreibung ist im Zeichen schon enthalten
    const k = mapKey(ks, code, { clientMac: I.platform === 'darwin', targetMac: isMac(), ctrlCmd: I.conn.ctrlCmd ?? (I.platform === 'darwin') !== isMac(), swapCmd: !!I.conn.swapCmd });
    if (k) r._handleKeyEvent(k, code, down, num, caps);
  };
}
// Eigener Server: Tasten nach ihrer Lage, Zusatztasten der Maus und feines Rad an der VNC-Bibliothek vorbei
const direct = () => I.own && I.input >= 2; const pcKeys = () => direct() && I.platform === 'darwin' && !isMac() && I.pcKeys;
function hookInput(r) {
  if (!I.own) return; r._extendedPointerEventSupported = direct(); const cv = r._canvas; const down = new Map(); const wheel = new Wheel(I.platform === 'darwin'); const ok = () => rfb === r && ready && !r.viewOnly;
  const key = (sc, on) => { if (ok()) chan.send(new Uint8Array([251, on ? 1 : 0, sc >> 8, sc & 255])); }; const up = (code) => { const sc = down.get(code); if (sc) { down.delete(code); key(sc, false); } }; const allUp = () => { for (const c of [...down.keys()]) up(c); };
  // Zurück (128) und Vor (256): als ganzer Klick, denn der Mac meldet beim Loslassen nicht immer etwas Brauchbares
  const nav = (bit, e) => { if (!ok() || !direct()) return; if (e && e.clientX !== undefined) { const b = cv.getBoundingClientRect(); r._mousePos = { x: Math.max(0, Math.min(b.width - 1, e.clientX - b.left)), y: Math.max(0, Math.min(b.height - 1, e.clientY - b.top)) }; } const p = r._mousePos; if (p.x === undefined) return; const m = r._mouseButtonMask & 7; r._sendMouse(p.x, p.y, m | bit); r._sendMouse(p.x, p.y, m); };
  r.nav = nav; for (const t of ['mousedown', 'mouseup', 'auxclick']) cv.addEventListener(t, (e) => { if (!direct() || (e.button !== 3 && e.button !== 4)) return; own(e); if (t === 'mousedown') nav(e.button === 3 ? 128 : 256, e); }, true);
  let metaAt = 0; const own = (e) => { e.preventDefault(); e.stopImmediatePropagation(); }; const isMeta = (c) => /^(Meta|OS)/.test(c);
  cv.addEventListener('keydown', (e) => {
    if (!pcKeys()) { allUp(); return; } own(e); if (!ok()) return; const sc = scancode(e.code, e.key, true, I.pcSwap); if (!sc) return;
    if (e.code === 'CapsLock') { key(sc, true); key(sc, false); return; }
    if (e.code === 'Delete' && (I.pcSwap ? e.metaKey : e.ctrlKey) && e.altKey) { call('sas').catch(fail); return; }
    // Manche Maustreiber schicken für „Zurück“ und „Vor“ die Tasten Cmd+[ und Cmd+], ohne dass jemand Cmd drückt
    const held = [...down.keys()].some(isMeta); if (isMeta(e.code) && !e.repeat) metaAt = performance.now();
    if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight') && (!held || performance.now() - metaAt < 25)) { if (held) { key(0x1d, true); key(0x1d, false); } nav(e.code === 'BracketLeft' ? 128 : 256); return; }
    down.set(e.code, sc); key(sc, true);
    // Solange Cmd/Windows gedrückt ist, meldet macOS das Loslassen anderer Tasten nicht
    if (e.metaKey && !isMeta(e.code) && !/^(Shift|Control|Alt)/.test(e.code)) up(e.code);
  }, true);
  cv.addEventListener('keyup', (e) => { if (!pcKeys()) return; own(e); if (e.code === 'CapsLock') { const sc = scancode(e.code, e.key, true, I.pcSwap); key(sc, true); key(sc, false); return; } up(e.code); if (isMeta(e.code)) for (const c of [...down.keys()]) if (!/^(Shift|Control|Alt|Meta|OS)/.test(c)) up(c); }, true);
  cv.addEventListener('blur', allUp); window.addEventListener('blur', () => { if (rfb === r) allUp(); });
  cv.addEventListener('wheel', (e) => { if (!direct()) return; own(e); if (!ok()) return; const [x, y] = wheel.add(e.deltaX, e.deltaY, e.deltaMode); if (x || y) { const b = new DataView(new ArrayBuffer(5)); b.setUint8(0, 252); b.setInt16(1, x); b.setInt16(3, y); chan.send(new Uint8Array(b.buffer)); } }, { capture: true, passive: false });
}
// Bewegte Bereiche als Video: melden, welche Codecs dieses Gerät annimmt
let vid = null; let noVideo = 0; // Codecs, an denen dieses Gerät gescheitert ist
async function sendVideo() {
  if (!I.own || I.input < 3) return; const r = rfb; const m = I.conn.video || 'auto'; const can = await codecs(); if (rfb !== r || !ready) return;
  chan.send(new Uint8Array([253, (m === 'off' ? 0 : mask(m, can, noVideo) & ~noVideo) | (game ? 128 : 0)]));
}
window.videoStats = () => (mac || vid) && { ...(mac || vid).stats, on: !!(mac && mac.on) };
// Mac: Bild als Video über SSH, sofern RemoteLink dort installiert ist
const macCan = () => !I.own && isMac() && !!I.conn.ssh; let macT = 0;
function macVideo(fresh) {
  if (!macCan()) return; if (fresh) { macKey = ''; if (mac) mac.stop(); mac = null; }
  clearTimeout(macT); macT = setTimeout(async () => {
    const r = rfb; if (!r || !ready || !r._display.width) return; const d = r._display; const g = region(d) || { x: 0, y: 0, w: d.width, h: d.height }; const m = I.conn.video || 'auto'; const q = I.conn.quality ?? 7;
    const key = [g.x, g.y, g.w, g.h, d.width, d.height, m, q].join(); if (key === macKey) return; macKey = key; if (mac) mac.stop(); mac = null; if (m === 'off' || (noVideo & H264)) return;
    const can = await codecs(); if (rfb !== r || key !== macKey) return; const kbit = Math.round(g.w * g.h / 1000 * 60 * 0.09 * (q >= 9 ? 1.75 : q <= 3 ? 0.35 : 1));
    mac = new MacVideo({ rfb: r, wish: { x: g.x / d.width, y: g.y / d.height, w: g.w / d.width, h: g.h / d.height, codecs: mask(m, can, noVideo), kbit: Math.max(1500, Math.min(80000, kbit)) }, open: (id, w) => call('video-open', id, w).catch(fail), close: chanClose, bad: (c) => { noVideo |= c || 3; if (!(noVideo & H264)) { macVideo(true); return true; } return false; }, send: (id, t) => chanSend(id, new TextEncoder().encode(t)), note: (t) => { if (t !== macSaid) { macSaid = t; toast(t); } } });
  }, 250);
}
// --- Bildprofile und Spielemodus ---
const pic = () => resolve(I.profiles.list, I.profiles.std, I.conn); const own1 = () => I.own && I.input >= 3; let game = null; let gameT; let gameOff = ''; let driverAsked = false; let bench = null; let stat = null; let links = { here: 0, there: 0, raw: false };
function applyPic() {
  const p = pic(); I.conn.quality = p.quality; I.conn.video = p.video; if (rfb) rfb.qualityLevel = p.quality; $('#pic').textContent = p.mode === 'game' && own1() && !gameOff ? 'Spielemodus' : 'Bild'; playFit(); playGame(); sendVideo(); macVideo(true);
}
// Auflösung dort an diesen Bildschirm anpassen. Beim Wechsel des Monitors oder Ausschalten stellt der PC sie zurück.
let fitSaid = ''; const canFit = () => I.own && !!I.display; function playFit() { if (!I.own || !ready) return; const on = canFit() && pic().fit && monitor && monitor !== '*' && !noTouch(); call('fit', on ? monitor : '').catch(fail); if (!on) fitSaid = ''; }
let moveT; window.addEventListener('resize', () => { clearTimeout(moveT); moveT = setTimeout(playFit, 1000); });
// Virtueller Monitor: für PCs, deren Monitor aus oder abgesteckt ist
let vmonSaid = false; function drawVmon(v) {
  I.vmon = v; if (vmonSaid || !v.none || v.kind !== 'none') return; vmonSaid = true; toast('Dort ist kein Monitor an, darum kann die Auflösung niedrig sein. Abhilfe: Bild → Virtueller Monitor.', 9000);
}
function toggleVmon(on) { toast(on ? 'Virtueller Monitor wird eingeschaltet …' : 'Virtueller Monitor wird ausgeschaltet …', 4000); call('vmon', on).catch(fail); }
function toggleFit() { const b = resolve(I.profiles.list, I.profiles.std, { profile: I.conn.profile }); setPic({ tune: diff(b, { ...pic(), fit: !pic().fit }) }); }
const setPic = (o) => { noVideo = 0; gameOff = ''; macSaid = ''; opt(o); applyPic(); rfb?.focus(); };
// Höchstens so viele Bilder, wie der Bildschirm hier zeigen kann: Mehr würde nur Encoder und Decoder beschäftigen
async function gameWish() { const p = pic(); const here = await call('here-hz').catch(() => 0); return { codecs: mask(p.video, await codecs(), noVideo), height: p.height, fps: here ? Math.min(p.fps || here, here) : p.fps, kbit: p.kbit, quality: p.quality, monitor }; }
let warned = ''; function gameInfo(i) {
  const p = pic(); const old = /^raw/.test(p.video) && i.codec < 4; const t = old ? (links.raw ? 'Unkomprimiert geht hier nicht, darum läuft das Spiel als Video.' : 'Unkomprimiert braucht am anderen PC RemoteLink 1.14. Bis dahin läuft das Spiel als Video.') : tight(i.need, i.links); if (t && t !== warned) toast(t, 10000); warned = t;
}
async function playGame() {
  clearTimeout(gameT); const want = ready && own1() && pic().mode === 'game' && !gameOff && !bench; if (!want) { if (game) { const g = game; game = null; g.stop(); sendVideo(); } return; }
  const w = await gameWish(); links = await call('link').catch(() => links); if (game) { if (!game.dead) { const k = JSON.stringify(w); if (k !== game.wishKey) { game.wishKey = k; game.set(w, pic()); } return; } } if (!ready || !rfb) return;
  const over = (why, code) => { if (game !== g) return; game = null; if (code === 'lost') { gameT = setTimeout(playGame, 1500); return; } gameOff = why || 'aus'; if (why) toast(why, 9000); applyPic(); };
  const g = new Game({ rfb, wish: w, pic: pic(), open: async (id, x) => { await sendVideo(); call('game-open', id, 'game', x).catch(fail); }, close: chanClose, send: chanSend, note: toast, fail: over, bad: (c) => { noVideo |= c || 3; if (noVideo & H264 && !(w.codecs & ~noVideo)) return false; playGame(); return true; }, key: (c) => rfb?.sendKey(0xff1b, c) });
  g.links = links; g.onInfo = gameInfo; g.wishKey = JSON.stringify(w); g.onDriver = () => { if (driverAsked) return; driverAsked = true; call('pad-driver').then((ok) => { if (ok) toast('Der Controller-Treiber ist eingerichtet. Der Controller wird in ein paar Sekunden erkannt.', 8000); }).catch(fail); }; game = g;
}
window.gameStats = () => game && { ...game.stats, info: game.info, live: game.live(), n: game.frames.length, last: game.frames.at(-1), on: game.on, seen: game.seen, locked: game.mouse.locked, mouse: game.mouse.rate, beat: { ...game.beat.judder(), period: game.beat.period(), d: [0.05, 0.5, 0.95].map((q) => quant(game.beat.d, q)) } };
function showStat() { if (stat) { stat.stop(); stat = null; rfb?.focus(); return; } stat = panel(() => game, { copy: (t) => call('copy-text', t).then(() => toast('Kopiert.', 1500)), analyse: () => { showStat(); analyse().catch(fail); }, close: showStat, set: () => current(I.profiles.list, I.profiles.std, I.conn), measure: () => measureInput().catch(fail) }); $('#screen').append(stat); }
async function measureInput() { const g = game; if (!g) throw new Error('Die Messung braucht den Spielemodus.'); g.input = await g.measure((t) => toast(t, 1500)); window.inputReport = g.input; if (!stat) showStat(); return g.input; }
async function tunePic() {
  const base = resolve(I.profiles.list, I.profiles.std, { profile: I.conn.profile }); links = await call('link').catch(() => links); const m = monitors.find((x) => x.id === monitor) || monitors.find((x) => x.primary) || monitors[0]; const f = form(pic(), undefined, { w: m?.w, h: m?.h, hz: game?.info?.hz || 60, ...links }); const d = el('dialog', { class: 'pdlg' }); const fm = el('form', {}, el('h1', {}, 'Nur für diesen PC anpassen'), el('p', { class: 'dim' }, `Ausgangspunkt ist das Profil „${base.name}“.`), f.node, el('div', { class: 'row wrap' }, el('button', { type: 'button', class: 'flat', onclick: () => { d.close(); savePic(f.get()); } }, 'Als neues Profil …'), el('span', { class: 'grow' }), el('button', { type: 'button', class: 'flat', onclick: () => d.close() }, 'Abbrechen'), el('button', { class: 'pri' }, 'Übernehmen')));
  fm.addEventListener('submit', (e) => { e.preventDefault(); d.close(); setPic({ tune: diff(base, f.get()) }); }); d.append(fm); document.body.append(d); d.addEventListener('close', () => { d.remove(); rfb?.focus(); }); d.showModal();
}
async function savePic(v) { const r = await editProfile({ ...v, id: undefined, name: '' }, { removable: false, title: 'Neues Profil' }); if (!r) return; const id = await call('profile-put', r.profile); setPic({ profile: id, tune: null }); }
async function changeProfile() { const p = resolve(I.profiles.list, I.profiles.std, { profile: I.conn.profile }); const r = await editProfile(p, { removable: I.profiles.list.length > 1, title: `Profil „${p.name}“ bearbeiten` }); if (r?.remove) await call('profile-del', p.id); else if (r) await call('profile-put', r.profile); }
// Nach der Analyse mit der gewählten Einstellung noch die Eingabe messen
async function measureAfter(box, o, d, here) {
  const say = (t) => box.replaceChildren(el('p', { class: 'dim' }, t)); say('Die Eingabe wird gemessen, sobald das Bild läuft …'); const t0 = Date.now(); while (d.open && !(game?.on && game.seen > 20 && game.clock) && Date.now() - t0 < 12000) await new Promise((r) => setTimeout(r, 200)); if (!d.open) return;
  try { if (!game?.on) throw new Error('Das Bild steht gerade still.'); const g = game; g.input = await g.measure(say); window.inputReport = g.input; const l = inputText(g.input, here); box.replaceChildren(...l.map((t) => el('p', {}, t))); o.text += `\n${l.join('\n')}`; } catch (e) { say(`Eingabe nicht gemessen: ${e.message}`); }
}
// Alle Arten messen, die beste einstellen. Das Bild ruht so lange.
async function analyse() {
  if (bench) return; const list = el('div', { class: 'bres' }); const d = el('dialog', { class: 'pdlg wide' }, el('form', { method: 'dialog' }, el('h1', {}, 'Analyse'), list, el('div', { class: 'row wrap' }, el('span', { class: 'grow' }), el('button', { class: 'flat' }, 'Schließen')))); document.body.append(d); d.addEventListener('close', () => { d.remove(); if (bench) bench.stop(); bench = null; applyPic(); rfb?.focus(); }); d.showModal();
  const hz = game?.info?.hz; const w = { ...(await gameWish()), codecs: await codecs() | 12 }; links = await call('link').catch(() => links); const say = (t) => list.replaceChildren(el('p', {}, t), el('progress')); const b = new Bench({ wish: w, links, open: (id, x) => call('game-open', id, 'bench', x).catch(fail), close: chanClose, send: chanSend, step: say, done: (err, r) => {
    if (bench !== b) return; bench = null; if (err) { list.replaceChildren(el('p', { class: 'bad' }, err)); return; } const both = Math.min(r.hz || hz || 60, r.here || 999); const o = report(r, both); window.benchReport = o; const set = () => current(I.profiles.list, I.profiles.std, I.conn); const old = set();
    const row = el('div', { class: 'row wrap' }, el('button', { type: 'button', onclick: () => call('copy-text', o.text).then(() => toast('Kopiert.', 1500)) }, 'Bericht kopieren')); 
    const before = { profile: I.conn.profile, tune: I.conn.tune || null }; const inp = el('div'); if (o.best) { setPic({ tune: diff(resolve(I.profiles.list, I.profiles.std, { profile: I.conn.profile }), { ...pic(), ...setting(o.best, both) }) }); o.say.push('Diese Einstellung ist jetzt für diesen PC aktiv.'); o.lines.push(['Einstellung vorher', old], ['Einstellung jetzt', set()]); o.text += `\nEinstellung vorher: ${old}\nEinstellung jetzt: ${set()}`; row.append(el('button', { type: 'button', onclick: (e) => { e.target.disabled = true; setPic(before); o.text += '\nDanach wieder auf die vorherige Einstellung gestellt.'; toast('Die vorherige Einstellung gilt wieder.', 2500); } }, 'Zurück zur vorherigen')); measureAfter(inp, o, d, r.here); }
    list.replaceChildren(...o.say.map((t) => el('p', {}, t)), inp, el('table', {}, ...o.lines.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v)))), el('table', {}, el('tr', {}, ...['Art', 'Kodieren dort', 'Darstellen hier', 'Verzögerung', 'Bedarf', 'Ergebnis'].map((t) => el('th', {}, t))), ...o.table.map((t) => el('tr', { title: t[6], class: t[0][0] === '★' ? 'best' : '' }, ...t.slice(0, 6).map((x) => el('td', {}, x))))), row);
  } }); bench = b; playGame();
}
$('#pic').onclick = () => { const l = I.profiles.list; const cur = resolve(l, I.profiles.std, { profile: I.conn.profile }).id; const t = !!I.conn.tune; const g = own1(); const s = (mac || vid)?.stats; const run = s && s.codec && Date.now() - (s.at || 0) < 60000 && !game ? ` (Video: ${s.codec === 2 ? 'H.265' : 'H.264'}${s.hw ? ', Hardware' : ''})` : '';
  openMenu($('#pic'), [{ h: `Profil${run}` }, ...l.map((p) => ({ t: p.id === cur && t ? `${p.name}, angepasst` : p.name, on: p.id === cur, f: () => setPic({ profile: p.id, tune: null }) })), '-', { t: 'Nur für diesen PC anpassen …', f: () => tunePic().catch(fail) }, { t: 'Dieses Profil bearbeiten …', f: () => changeProfile().catch(fail) }, { t: 'Neues Profil …', f: () => savePic(pic()).catch(fail) }, isMac() && !I.conn.ssh && '-', isMac() && !I.conn.ssh && { t: 'Als Video: dafür SSH einschalten', f: () => toast('In der Übersicht die Verbindung bearbeiten und dort SSH einschalten. RemoteLink muss auch am Mac installiert sein.') },
    canFit() && '-', canFit() && { t: 'Auflösung dort an diesen Bildschirm anpassen', on: !!pic().fit, f: toggleFit }, I.own && I.vmon?.kind && '-', I.own && I.vmon?.kind && { t: 'Virtueller Monitor, echte solange aus', on: I.vmon.on, f: () => toggleVmon(!I.vmon.on) }, g && '-', g && { t: 'Messwerte einblenden', on: !!stat, f: showStat }, game && { t: 'Eingabe messen: Klick bis Bild', f: () => measureInput().catch(fail) }, g && { t: 'Analyse: alles messen und einstellen', f: () => analyse().catch(fail) }, game && { t: 'Maus fangen (Strg+Alt+M)', on: game.mouse.locked || !!game.mouse.forced, f: () => setTimeout(() => game?.mouse.toggle(), 50) }]); };
const press = (...ks) => { if (!rfb) return; for (const k of ks) rfb.sendKey(k, '', true); for (const k of [...ks].reverse()) rfb.sendKey(k, '', false); rfb.focus(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function typeClip() {
  const t = (await call('clip-text')).replace(/\r\n?/g, '\n'); if (!t) { toast('Die Zwischenablage enthält keinen Text.'); return; } if (t.length > 5000) { toast('Der Text ist zum Eintippen zu lang (höchstens 5000 Zeichen).'); return; }
  const r = rfb; r?.focus(); let n = 0; for (const ch of t) { if (rfb !== r || !r) return; const k = charKeysym(ch); if (k) { r.sendKey(k, '', true); r.sendKey(k, '', false); } if (++n % 5 === 0) await sleep(20); }
}
// --- Ton des anderen Geräts ---
let sound = null; let soundT; const canSound = () => I.own || (isMac() && I.conn.ssh);
const drawSound = () => { const m = I.conn.sound; const b = $('#snd'); b.hidden = !canSound(); const on = !!sound; b.classList.toggle('pri', on); b.classList.toggle('flat', !on); b.textContent = !on ? 'Ton' : m === 'here' && I.own ? 'Ton nur hier' : 'Ton an'; b.title = 'Ton des anderen Geräts hier hören'; };
function playSound(auto) {
  clearTimeout(soundT); if (sound) sound.stop(); sound = null; const m = I.conn.sound; if (canSound() && ready && (m === 'both' || m === 'here')) {
    const s = new Sound({ open: (id) => call('audio-open', id, { mute: m === 'here', low: (I.conn.quality ?? 7) <= 3, auto }).catch(fail), close: chanClose, note: toast, end: (why) => { if (sound !== s) return; sound = null; drawSound(); if (why === 'lost') soundT = setTimeout(() => playSound(true), 3000); } }); sound = s;
  } drawSound();
}
$('#snd').onclick = () => { const set = (v) => () => { opt({ sound: v }); playSound(false); rfb?.focus(); }; const m = sound ? I.conn.sound : 'off';
  openMenu($('#snd'), [{ h: 'Ton' }, { t: 'Aus', on: m === 'off', f: set('off') }, { t: I.own ? 'Hier und am anderen PC' : 'Hier abspielen', on: m === 'both' || (m === 'here' && !I.own), f: set('both') }, I.own && { t: 'Nur hier (dort stumm)', on: m === 'here', f: set('here') }]); };
const us = new Together({ call, chanSend, chanClose, view: () => rfb && ready && rfb._canvas.getBoundingClientRect(), monitor: () => monitor, focus: () => rfb?.focus(), sound: () => sound, menu: (...a) => openMenu(...a) });
window.soundStats = () => sound && sound.stats();
const drawPrivacy = (p) => { const b = $('#priv'); b.hidden = !p.can; b.textContent = p.on ? 'Dort ausgeblendet' : 'Dort ausblenden'; b.setAttribute('aria-pressed', p.on); b.classList.toggle('pri', p.on); }; $('#priv').onclick = () => { call('privacy', $('#priv').getAttribute('aria-pressed') !== 'true').then(() => rfb?.focus()).catch(fail); };
$('#paste').onclick = () => typeClip().catch(fail);

// --- Menüs ---
let menu = null; const closeMenu = () => { if (menu) { menu.btn.setAttribute('aria-expanded', 'false'); menu.box.remove(); menu = null; } };
function openMenu(btn, items) {
  const was = menu?.btn === btn; closeMenu(); if (was) return; const box = el('div', { class: 'menu', role: 'menu' });
  for (const i of items) { if (!i) continue; if (i === '-') box.append(el('hr')); else if (i.h) box.append(el('div', { class: 'h' }, i.h)); else box.append(el('button', { role: 'menuitem', onclick: () => { closeMenu(); i.f(); } }, i.t, i.on === undefined ? '' : el('span', {}, i.on ? '✓' : ''))); }
  document.body.append(box); const b = btn.getBoundingClientRect(); const side = document.body.classList.contains('side') && $('#bar').contains(btn); const fit = (v, room) => `${Math.max(6, Math.min(v, room - 6))}px`; box.style.top = side ? fit(b.top, innerHeight - box.offsetHeight) : `${b.bottom + 4}px`; box.style.left = fit(side ? b.right + 8 : b.left, innerWidth - box.offsetWidth); btn.setAttribute('aria-expanded', 'true'); menu = { btn, box }; box.querySelector('button')?.focus();
}
document.addEventListener('mousedown', (e) => { if (menu && !menu.box.contains(e.target) && !menu.btn.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (menu && e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }, true);
$('#keys').onclick = () => { const X = { ctrl: 0xffe3, alt: 0xffe9, win: 0xffeb, tab: 0xff09, esc: 0xff1b, shift: 0xffe1, del: 0xffff }; const m = macKeys(!!I.conn.swapCmd);
  openMenu($('#keys'), isMac() ? [{ t: 'Cmd + Tab (App wechseln)', f: () => press(m.cmd, X.tab) }, { t: 'Cmd + Leertaste (Spotlight)', f: () => press(m.cmd, 0x20) }, { t: 'Cmd + Q (App beenden)', f: () => press(m.cmd, 0x71) }, { t: 'Cmd + Option + Esc (Sofort beenden)', f: () => press(m.cmd, m.option, X.esc) }, { t: 'Ctrl + ↑ (Mission Control)', f: () => press(X.ctrl, 0xff52) }, '-', { t: 'Maus und Tasten prüfen …', f: inputProbe }]
    : [{ t: 'Strg + Alt + Entf', f: () => { if (I.own) call('sas').catch(fail); else { rfb?.sendCtrlAltDel(); rfb?.focus(); } } }, { t: 'Windows-Taste', f: () => press(X.win) }, { t: 'Alt + Tab', f: () => press(X.alt, X.tab) }, { t: 'Alt + F4', f: () => press(X.alt, 0xffc1) }, { t: 'Task-Manager (Strg + Umschalt + Esc)', f: () => press(X.ctrl, X.shift, X.esc) }, { t: 'Windows + D (Desktop)', f: () => press(X.win, 0x64) }, { t: 'Windows + L (Sperren)', f: () => press(X.win, 0x6c) }, '-', { t: 'Maus und Tasten prüfen …', f: inputProbe }]); };
$('#more').onclick = () => { const cross = (I.platform === 'darwin') !== isMac(); const cc = I.conn.ctrlCmd ?? cross;
  openMenu($('#more'), [{ t: 'Leiste am linken Rand', on: side(), f: () => setSide(!side()) }, '-', setpw && { t: 'Passwort dieses PCs ändern …', f: newPassword }, I.own && I.tv && { t: 'Auf Fernseher zeigen …', f: () => tv().catch(fail) }, { t: 'Nur zuschauen', on: !!I.conn.viewOnly, f: () => { opt({ viewOnly: !I.conn.viewOnly }); if (rfb) rfb.viewOnly = noTouch(); playFit(); } }, { t: 'Zwischenablage teilen', on: I.conn.clipboard !== false, f: () => opt({ clipboard: I.conn.clipboard === false }) }, us.can && !noTouch() && '-', us.can && !noTouch() && { t: 'PC neu starten …', f: () => restart(false).catch(fail) }, us.can && us.safe && !noTouch() && { t: 'Im abgesicherten Modus neu starten …', f: () => restart(true).catch(fail) }, us.can && us.off && !noTouch() && { t: 'PC herunterfahren …', f: () => shutdown().catch(fail) }, (cross || isMac()) && '-', direct() && I.platform === 'darwin' && !isMac() && { h: 'Tastatur' }, direct() && I.platform === 'darwin' && !isMac() && { t: 'Wie eine PC-Tastatur (1:1)', on: I.pcKeys, f: () => { I.pcKeys = true; call('pc-keys', true).catch(fail); } }, pcKeys() && { t: 'Strg und Windows-Taste tauschen', on: !!I.pcSwap, f: () => { I.pcSwap = !I.pcSwap; call('pc-swap', I.pcSwap).catch(fail); } }, direct() && I.platform === 'darwin' && !isMac() && { t: 'Mac-Tastatur (Cmd = Strg)', on: !I.pcKeys, f: () => { I.pcKeys = false; call('pc-keys', false).catch(fail); } }, cross && !pcKeys() && { t: I.platform === 'darwin' ? 'Cmd wirkt dort als Strg (Cmd+C kopiert)' : 'Strg wirkt dort als Cmd (Strg+C kopiert)', on: cc, f: () => opt({ ctrlCmd: !cc }) }, isMac() && { t: 'Cmd und Option vertauschen (falls falsch herum)', on: !!I.conn.swapCmd, f: () => opt({ swapCmd: !I.conn.swapCmd }) }]); };

async function tv() {
  const l = $('#tvl'); l.replaceChildren(el('div', { class: 'empty' }, 'Wird geladen …')); $('#tvd').showModal();
  $('#tvlink').replaceChildren(linkRow((c, ...a) => call(`s-${c}`, ...a), () => ({ monitor })));
  try { const s = await call('s-tv-state'); let drawn = false; await tvList((c, ...a) => call(`s-${c}`, ...a), l, () => ({ monitor }), (r) => { if (!drawn) { drawn = true; $('#tvs').replaceChildren(soundSelect(s.options, r.speakers, (o) => call('s-tv-options', o), r.sonos), wideBox(s.options, (o) => call('s-tv-options', o))); } }); } catch (e) { l.replaceChildren(el('div', { class: 'empty bad' }, e.message)); }
}

// --- Vollbild ---
// Ins Vollbild führen zwei Wege: unser Knopf und der des Systems (am Mac der grüne). Die Leiste muss in beiden Fällen weichen.
let winFull = false; const isFull = () => !!document.fullscreenElement || winFull; let wasFull = false;
async function full() { if (I.platform === 'darwin') { await call('full-mac'); rfb?.focus(); return; } if (document.fullscreenElement) { await document.exitFullscreen(); return; } if (winFull) { await call('full-off'); return; } await document.documentElement.requestFullscreen(); try { await navigator.keyboard?.lock(); } catch { /* nicht unterstützt */ } rfb?.focus(); }
function drawFull() {
  const f = isFull(); if (f === wasFull) return; wasFull = f; document.body.classList.toggle('full', f); $('#bar').classList.remove('show'); $('#fulls').textContent = f ? 'Vollbild beenden' : 'Vollbild'; if (!f) { navigator.keyboard?.unlock?.(); return; }
  if ($('#bar').contains(document.activeElement)) { document.activeElement.blur(); rfb?.focus(); } toast(`Leiste: Maus an den ${side() ? 'linken' : 'oberen'} Rand. Beenden: Strg+Alt+Enter.`, 3500);
}
document.addEventListener('fullscreenchange', drawFull);
const side = () => document.body.classList.contains('side'); const setSide = (on) => { document.body.classList.toggle('side', on); localStorage.setItem('leiste', on ? 'links' : 'oben'); }; if (localStorage.getItem('leiste') === 'oben') document.body.classList.remove('side');
// Kurz am Rand bleiben genügt. Nur vorbeistreifen soll die Leiste nicht herausholen, und mit gefangener Maus gibt es keinen Rand.
let hideT; let showT = null; const noShow = () => { clearTimeout(showT); showT = null; };
document.addEventListener('mousemove', (e) => {
  if (!isFull() || document.pointerLockElement) { noShow(); return; } const b = $('#bar'); const at = side() ? e.clientX : e.clientY; const far = (side() ? b.offsetWidth : b.offsetHeight) + 25;
  if (at <= 2) { clearTimeout(hideT); if (!showT && !b.classList.contains('show')) showT = setTimeout(() => { showT = null; b.classList.add('show'); }, 120); return; } noShow(); if (at <= far) clearTimeout(hideT); else if (!menu) { clearTimeout(hideT); hideT = setTimeout(() => b.classList.remove('show'), 350); }
}, true);
$('#fulls').onclick = () => full().catch(fail); $('#quit').onclick = () => { ended = true; window.close(); };

// --- Dialoge ---
const modal = (d) => new Promise((res) => { d.returnValue = ''; d.showModal(); d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }); });
async function ask(label, title, val = '', pw = false) { $('#askt').textContent = title; $('#askl').textContent = label; const i = $('#aski'); i.type = pw ? 'password' : 'text'; i.value = val; $('#askr').hidden = !pw; const p = modal($('#ask')); i.focus(); i.select(); if (!(await p)) return null; return pw ? { value: i.value, remember: $('#askc').checked } : i.value; }

// --- Dateien ---
const FI = { dir: '', sep: '/', list: [], sel: new Set(), anchor: 0, seq: 0 }; const joinP = (a, b) => (a === '' ? b : a.endsWith(FI.sep) ? a + b : a + FI.sep + b);
const svg = (d, c) => { const n = 'http://www.w3.org/2000/svg'; const s = document.createElementNS(n, 'svg'); s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(n, 'path'); p.setAttribute('d', d); p.setAttribute('fill', c); s.append(p); return s; };
const pathFor = (e) => e.path || joinP(FI.dir, e.name);
async function nav(p) {
  const n = ++FI.seq; const l = await call('fs-list', p); if (n !== FI.seq) return; FI.dir = p; FI.sel.clear(); $('#path').value = p || 'Alle Laufwerke';
  FI.list = l.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, 'de', { numeric: true })); drawFiles();
}
function drawFiles() {
  $('#entries').replaceChildren(...(FI.list.length ? FI.list.map((e, i) => el('div', { class: 'ent', role: 'option', 'aria-selected': FI.sel.has(i), title: e.name, onclick: (v) => { if (v.shiftKey) { FI.sel.clear(); for (let k = Math.min(FI.anchor, i); k <= Math.max(FI.anchor, i); k++) FI.sel.add(k); } else if (v.ctrlKey || v.metaKey) { if (!FI.sel.delete(i)) FI.sel.add(i); FI.anchor = i; } else { FI.sel = new Set([i]); FI.anchor = i; } marks(); }, ondblclick: () => { if (e.dir) nav(pathFor(e)).catch(fail); else download([e]); } }, e.dir ? svg('M1 3h5l1.5 2H15v8.5H1z', 'var(--acc)') : svg('M3 1h7l3 3v11H3z', 'var(--dim)'), el('span', {}, e.name), el('span', { class: 'dim' }, e.dir ? '' : size(e.size)))) : [el('div', { class: 'empty' }, 'Ordner ist leer. Dateien einfach hierher ziehen.')])); marks();
}
function marks() { [...$('#entries').children].forEach((c, i) => c.setAttribute('aria-selected', FI.sel.has(i))); $('#get').disabled = !FI.sel.size; }
const chosen = () => [...FI.sel].map((i) => ({ ...FI.list[i], path: pathFor(FI.list[i]) })); const download = (l, a) => call('download', l.map((e) => ({ ...e, path: pathFor(e) })), !!a).catch(fail);
async function toggleFiles(show = $('#files').hidden) {
  $('#files').hidden = !show; $('#fbtn').setAttribute('aria-pressed', show); if (!show) { rfb?.focus(); return; }
  if (FI.ready) { nav(FI.dir).catch(fail); return; } $('#entries').replaceChildren(el('div', { class: 'empty' }, 'Wird geladen …'));
  try { const { places, sep } = await call('fs-places'); FI.sep = sep; FI.ready = true; $('#places').replaceChildren(...places.map((p) => el('option', { value: p.path }, p.name)), el('option', { value: '' }, sep === '\\' ? 'Alle Laufwerke' : 'Ganzes System')); await nav(places[0]?.path || ''); } catch (e) { $('#entries').replaceChildren(el('div', { class: 'empty sel' }, e.message)); }
}
$('#fbtn').onclick = () => toggleFiles(); $('#places').onchange = () => nav($('#places').value).catch(fail); $('#rel').onclick = () => nav(FI.dir).catch(fail);
$('#up').onclick = () => { const s = FI.sep; let d = FI.dir; if (!d || d === '/') return; if (d.endsWith(s)) d = d.slice(0, -1); if (/^[A-Z]:$/i.test(d)) { nav('').catch(fail); return; } const i = d.lastIndexOf(s); let u = d.slice(0, i); if (u === '' && s === '/') u = '/'; if (/^[A-Z]:$/i.test(u)) u += s; nav(u).catch(fail); };
$('#path').onkeydown = (e) => { if (e.key === 'Enter') nav($('#path').value.trim()).catch(fail); };
$('#send').onclick = () => call('upload', FI.dir).catch(fail); $('#get').onclick = () => download(chosen());
$('#fmore').onclick = () => openMenu($('#fmore'), [FI.sel.size && { t: 'Herunterladen in …', f: () => download(chosen(), true) }, { t: 'Neuer Ordner', f: async () => { const n = await ask('Name', 'Neuer Ordner'); if (n) await call('fs-mkdir', joinP(FI.dir, n)).then(() => nav(FI.dir)).catch(fail); } }, FI.sel.size === 1 && { t: 'Umbenennen', f: async () => { const [e] = chosen(); const n = await ask('Neuer Name', 'Umbenennen', e.name); if (n && n !== e.name) await call('fs-rename', e.path, joinP(FI.dir, n)).then(() => nav(FI.dir)).catch(fail); } }, FI.sel.size && { t: 'Löschen', f: () => call('fs-remove', chosen()).then((r) => r && nav(FI.dir)).catch(fail) }]);
for (const [sel, dir] of [['#screen', () => ''], ['#files', () => FI.dir]]) { const t = $(sel); const mark = sel === '#files' ? $('#entries') : t;
  t.addEventListener('dragover', (e) => { if (I.hasFiles && e.dataTransfer.types.includes('Files')) { e.preventDefault(); mark.classList.add('drop'); } }); t.addEventListener('dragleave', () => mark.classList.remove('drop'));
  t.addEventListener('drop', (e) => { e.preventDefault(); mark.classList.remove('drop'); const f = [...e.dataTransfer.files].map(pathOf).filter(Boolean); if (f.length && I.hasFiles) { const d = dir(); call('upload', d, f).then(() => { if (!d) toast('Wird übertragen.'); }).catch(fail); if ($('#files').hidden) toggleFiles(true); } }); }
document.addEventListener('dragover', (e) => e.preventDefault()); document.addEventListener('drop', (e) => e.preventDefault());
function job(j) {
  let b = document.getElementById(`j${j.id}`); if (!b) { b = el('div', { class: 'job', id: `j${j.id}` }); $('#jobs').prepend(b); } const run = ['läuft', 'wartet'].includes(j.state);
  b.replaceChildren(el('div', { class: 'row' }, el('span', { class: 'nm grow' }, `${j.kind === 'up' ? '↑' : '↓'} ${j.name || 'Vorbereitung …'}`), run ? el('button', { onclick: () => call('cancel-transfer', j.id) }, 'Abbrechen') : j.state === 'fertig' && j.target ? el('button', { onclick: () => call('reveal', j.id) }, 'Anzeigen') : null), run ? el('progress', { max: j.total || 1, value: j.done }) : el('span', { class: j.state === 'fehler' ? 'bad sel' : 'dim' }, j.state === 'fehler' ? j.error : j.state === 'fertig' ? `Fertig, ${size(j.total)}` : 'Abgebrochen'));
  if (!run) { if (j.kind === 'up' && FI.ready && !$('#files').hidden) nav(FI.dir).catch(() => {}); if (j.state === 'fehler') toast(`Übertragung fehlgeschlagen: ${j.error}`); }
}
// Zeigt, was dieses Gerät von Maus und Tastatur wirklich meldet; währenddessen geht nichts an die Gegenstelle
let probe = null;
function inputProbe() {
  if (probe) return; const list = el('pre', { class: 'sel' }); const lines = []; const show = (t) => { if (lines[0] && lines[0].t === t) lines[0].n++; else lines.unshift({ t, n: 1 }); lines.length = Math.min(lines.length, 14); list.textContent = lines.map((l) => l.t + (l.n > 1 ? `  ×${l.n}` : '')).join('\n'); };
  const mods = (e) => ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'].filter((k) => e[k]).map((k) => k.slice(0, -3)).join('+') || '–'; const box = el('div', { class: 'probe' }, el('h2', {}, 'Maus und Tasten prüfen'), el('p', { class: 'dim' }, 'Drücke die Tasten oder dreh das Rad. Hier steht, was dieses Gerät davon meldet. An die Gegenstelle geht nichts.'), !isMac() && !direct() && el('p', { class: 'bad' }, 'Der Server auf dem anderen PC ist zu alt für Zusatztasten und waagrechtes Rad. Er braucht RemoteLink 1.8 oder neuer.'), list, el('div', { class: 'row' }, el('button', { onclick: () => navigator.clipboard.writeText(list.textContent).then(() => toast('Kopiert.'), fail) }, 'Kopieren'), el('button', { class: 'pri', onclick: () => stop() }, 'Schließen')));
  const f = (e) => { if (box.contains(e.target) && e.type !== 'wheel' && (e.button === 0 || e.type === 'click')) return; e.preventDefault(); e.stopImmediatePropagation(); if (e.type === 'click') return; show(e.type === 'wheel' ? `Rad  x ${+e.deltaX.toFixed(3)}  y ${+e.deltaY.toFixed(3)}  Art ${e.deltaMode}  (${mods(e)})` : e.type.startsWith('key') ? `${e.type === 'keydown' ? 'Taste gedrückt' : 'Taste losgelassen'}  ${e.code || '?'}  „${e.key}“  (${mods(e)})` : `${e.type === 'mousedown' ? 'Maus gedrückt' : e.type === 'mouseup' ? 'Maus losgelassen' : e.type}  Taste ${e.button}  gehalten ${e.buttons}`); };
  const T = ['keydown', 'keyup', 'mousedown', 'mouseup', 'auxclick', 'contextmenu', 'wheel']; for (const t of T) window.addEventListener(t, f, { capture: true, passive: false }); const stop = () => { for (const t of T) window.removeEventListener(t, f, { capture: true }); box.remove(); probe = null; rfb?.focus(); }; probe = { show, stop }; document.body.append(box);
}
// --- Passwort des anderen PCs erneuern ---
let setpw = false; let keeps = true; let weakAsked = false;
function weakNote() {
  if (weakAsked) return; weakAsked = true; const b = $('#weak'); const hide = () => { b.hidden = true; rfb?.focus(); };
  b.replaceChildren(el('div', { class: 'row' }, el('span', { class: 'grow' }, 'Das Passwort dieses PCs ist kurz. Ein längeres schützt besser, merken musst du es dir nicht.'), el('button', { class: 'flat', onclick: () => { call('password-later').catch(fail); hide(); } }, 'Später'), el('button', { class: 'pri', onclick: () => { hide(); newPassword(); } }, 'Jetzt ändern'))); b.hidden = false;
}
async function newPassword() {
  const i = $('#npi'); const e = $('#npe'); e.hidden = true; i.value = suggest(); $('#npt').textContent = 'RemoteLink stellt es am anderen PC ein' + (keeps ? ' und speichert es hier' : '. Dieses Gerät kann keine Passwörter speichern, notiere es dir also') + '. Andere Geräte, die diesen PC steuern, fragen danach einmal nach dem neuen Passwort. Kopiere es dafür.';
  const d = $('#npw'); const f = d.querySelector('form'); $('#nps').onclick = () => { i.value = suggest(); }; $('#npc').onclick = () => call('copy-text', i.value).then(() => toast('Kopiert.', 1500), fail);
  f.onsubmit = async (v) => { if (v.submitter?.id !== 'npo') return; v.preventDefault(); const b = $('#npo'); b.disabled = true; e.hidden = true; try { await call('new-password', i.value); d.close('ok'); toast(`Das neue Passwort gilt ab jetzt${keeps ? ' und ist hier gespeichert' : ''}.`, 6000); } catch (x) { e.textContent = x.message; e.hidden = false; } finally { b.disabled = false; } };
  d.returnValue = ''; d.showModal(); d.addEventListener('close', () => rfb?.focus(), { once: true });
}
const setUs = (d) => { us.set(d, d || undefined); us.safe = !!(d && d.safe); us.off = !!(d && d.off); if (d) setRights(d.rights); };
on('session', (ev, d) => { if (ev === 'win-full') { winFull = d; drawFull(); } else if (ev === 'together') setUs(d); else if (ev === 'rights') setRights(d, true); else if (ev === 'chat') us.message(d); else if (ev === 'call') us.onCall(d); else if (ev === 'rec') us.rec.set(d); else if (ev === 'ended') { kicked = d; setTimeout(() => { if (kicked === d && !rfb) kicked = null; }, 5000); } else if (ev === 'profiles') { I.profiles = d; applyPic(); } else if (ev === 'setpw') { setpw = d.can; keeps = d.store; if (d.weak) weakNote(); } else if (ev === 'swipe') { if (probe) probe.show(`Wischgeste  ${d}`); else if (rfb && rfb.nav && (d === 'left' || d === 'right')) rfb.nav(d === 'left' ? 128 : 256); } else if (ev === 'ask-code') overlay('Bitte am anderen PC erlauben', el('span', {}, 'Dort erscheint eine Frage mit dieser Zahl:', el('b', { class: 'code' }, d), 'Stimmt sie überein, dort auf „Ja“ klicken.'), closeBtn()); else if (ev === 'privacy') { const old = I.input; I.input = d.input || I.input; const od = I.display; I.display = d.display; if (I.input !== old) applyPic(); else if (I.display !== od) playFit(); if (rfb && I.own) rfb._extendedPointerEventSupported = direct(); drawPrivacy(d); } else if (ev === 'monitors') { if (I.own) setMonitors(d); else useFrac(d); } else if (ev === 'vmon') drawVmon(d); else if (ev === 'display') { const t = d.ok ? '' : `Die Auflösung dort bleibt, wie sie ist: ${d.text}`; if (t && t !== fitSaid) toast(t, 9000); fitSaid = t; } else if (ev === 'transfer') job(d); else if (ev === 'notice') toast(d, 8000); else if (ev === 'toggle-fullscreen') full().catch(fail); else if (ev === 'clip-to-vnc') { if (ready) rfb?.clipboardPasteFrom(d); } });

I = await call('init'); document.title = I.conn.name || I.conn.host; monitor = I.monitor || ''; $('#scale').value = I.conn.scale || 'fit'; $('#fbtn').hidden = !I.hasFiles; { const p = pic(); I.conn.quality = p.quality; I.conn.video = p.video; } I.display = !!I.privacy.display; drawPrivacy(I.privacy); if (I.together) setUs(I.together); if (I.rec?.st) us.rec.set(I.rec);
setMonitors([]); if (I.vmon) drawVmon(I.vmon); monitor = I.monitor || ''; if (I.own && I.monitors.length) setMonitors(I.monitors); else if (!I.own && (I.conn.regions?.length || I.monitors.length)) { const keep = monitor; const l = I.conn.regions?.length ? I.conn.regions : I.monitors; const w = setInterval(() => { if (ready) { clearInterval(w); setMonitors(frac(l)); if (monitors.some((m) => m.id === keep)) pick(keep); } }, 200); }
connect();
