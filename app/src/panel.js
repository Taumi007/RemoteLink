'use strict';
// Der gesteuerte PC: zeigt, wer verbunden ist, und gibt Beenden, Rechte, Chat, Gespräch und
// Zeichnungen weiter. Der Server auf diesem PC liefert alles über 127.0.0.1.
const { BrowserWindow, screen } = require('electron'); const os = require('os');
const A = require('./link'); const store = require('./store');
const can = process.platform === 'win32' || process.env.REMOTELINK_TEST_PANEL === '1';
// Erst ab Windows 10 2004 lässt sich ein Fenster aus Aufnahmen heraushalten; davor wäre dort alles schwarz
const hides = process.platform === 'win32' && Number(os.release().split('.')[2]) >= 19041;
const EMPTY = { list: [], bars: [], show: false, capped: false };
let o = null; let link = null; let timer = null; let connecting = null; let win = null; let state = EMPTY; let chat = new Map(); let small = false; let closed = false; let last = []; const over = new Map();

const tell = (ev, d) => { if (win && !win.isDestroyed()) win.webContents.send('panel', ev, d); };
const send = (m) => { if (!link || link.sock.destroyed) throw new Error('Der Server auf diesem PC antwortet gerade nicht.'); link.f.writeJSON(m); };

function ensure() {
  if (!can || (link && !link.sock.destroyed)) return Promise.resolve(); clearTimeout(timer);
  if (!connecting) connecting = (async () => {
    const r = await A.openLocal(store.settings().serverPort, 'panel', {}, 5000); link = r; r.sock.setTimeout(0);
    (async () => { for (;;) { const b = await r.f.frame(1 << 20); if (b[0] === 1) tell('voice', b.subarray(1)); else if (b.length) event(JSON.parse(b.toString())); } })()
      .catch(() => {}).finally(() => { r.sock.destroy(); if (link === r) { link = null; event({ ev: 'people', ...EMPTY }); retry(5000); } });
  })().catch(() => retry(30000)).finally(() => { connecting = null; });
  return connecting;
}
function retry(ms) { clearTimeout(timer); timer = setTimeout(ensure, ms); timer.unref?.(); }

function event(m) {
  if (m.ev === 'people') {
    const had = state.list.length; state = { list: m.list, bars: m.bars, show: m.show, capped: m.capped }; const gone = had ? last.filter((i) => !m.list.some((v) => v.id === i)) : []; last = m.list.map((v) => v.id); for (const id of gone) for (const w of over.values()) if (!w.isDestroyed() && !w.waiting) w.webContents.send('panel', 'draw', { id, kind: 'clear' });
    for (const id of chat.keys()) if (!m.list.some((v) => v.id === id)) chat.delete(id);
    if (!m.list.length) { closed = false; small = false; for (const w of over.values()) if (!w.isDestroyed()) w.destroy(); over.clear(); if (win && !win.isDestroyed()) win.destroy(); } else {
      if (!had) closed = false; if ((m.show && !(win && !win.isDestroyed()) && !closed) || m.list.some((v) => v.call === 'in')) show();
    }
    tell('people', state); o.changed(state);
  } else if (m.ev === 'chat') {
    const l = chat.get(m.id) || []; l.push({ here: m.here, text: m.text, at: m.at }); chat.set(m.id, l.slice(-200)); if (!m.here) show(); tell('chat', m);
  } else if (m.ev === 'draw') draw(m); else if (m.ev === 'error') { if (win && !win.isDestroyed()) tell('error', m.text); else o.error(m.text); }
}

// --- Fenster ---
const SIZE = { big: [330, 470], small: [330, 46] };
function place(w) {
  const a = screen.getPrimaryDisplay().workArea; const [x, y] = SIZE[small ? 'small' : 'big']; w.setBounds({ x: a.x + a.width - x - 12, y: a.y + a.height - y - 12, width: x, height: y });
}
function show() {
  if (win && !win.isDestroyed()) { if (!win.isVisible()) win.showInactive(); return; }
  win = new BrowserWindow({ width: 330, height: 470, show: false, frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: false, alwaysOnTop: true, title: 'RemoteLink: verbunden', backgroundColor: o.bg(), icon: o.icon, webPreferences: o.webPreferences });
  win.setAlwaysOnTop(true, 'floating'); const w = win; w.once('ready-to-show', () => { place(w); w.showInactive(); }); w.on('closed', () => { if (win === w) win = null; }); w.loadURL('app://ui/panel.html');
}
function fold(v) { small = !!v; if (win) place(win); }
// Bei Sitzungen ohne Passwort bleibt das Fenster sichtbar, sonst darf man es schließen
function hide() { if (state.show) { fold(true); return small; } closed = true; if (win) win.close(); return false; }

// --- Zeichnungen: je Monitor ein durchsichtiges Fenster, das Klicks durchlässt ---
function display(a) {
  const px = (d) => (process.platform === 'win32' ? screen.dipToScreenRect(null, d.bounds) : d.bounds); const off = (d) => { const r = px(d); return Math.abs(r.x - a.x) + Math.abs(r.y - a.y); };
  return screen.getAllDisplays().sort((p, q) => off(p) - off(q))[0];
}
function draw(m) {
  const d = display(m.area); let w = over.get(d.id);
  if (!w || w.isDestroyed()) {
    if (m.kind === 'clear') return; w = new BrowserWindow({ ...d.bounds, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, enableLargerThanScreen: true, title: 'RemoteLink: Zeichnung', webPreferences: o.webPreferences });
    w.setIgnoreMouseEvents(true); w.setAlwaysOnTop(true, 'screen-saver'); if (hides) w.setContentProtection(true); over.set(d.id, w); w.waiting = [];
    w.webContents.once('did-finish-load', () => { w.setBounds(d.bounds); w.showInactive(); for (const x of w.waiting) w.webContents.send('panel', 'draw', x); w.waiting = null; }); w.on('closed', () => { if (over.get(d.id) === w) over.delete(d.id); }); w.loadURL('app://ui/overlay.html');
  }
  if (w.waiting) { if (w.waiting.length < 2000) w.waiting.push(m); } else w.webContents.send('panel', 'draw', m);
}
// Ist nichts mehr zu sehen, verschwindet auch das durchsichtige Fenster
function drawn(wc) { for (const w of over.values()) if (!w.isDestroyed() && w.webContents === wc) w.destroy(); }

function start(opts) { o = opts; if (can) ensure(); }
const num = (v) => Math.round(Number(v)) || 0;
module.exports = {
  start, ensure, hide, fold, drawn, active: () => state.list.length > 0, state: () => state, init: () => ({ ...state, small, chat: Object.fromEntries(chat) }),
  isPanel: (wc) => !!win && !win.isDestroyed() && win.webContents === wc, isOver: (wc) => [...over.values()].some((w) => !w.isDestroyed() && w.webContents === wc),
  end: (id, minutes) => send({ op: 'end', id: num(id), minutes: num(minutes) }), unbar: (host) => send({ op: 'unbar', host: String(host) }),
  rights: (id, r) => send({ op: 'rights', id: num(id), control: !!r.control, files: !!r.files, clip: !!r.clip }), chat: (id, text) => send({ op: 'chat', id: num(id), text: String(text) }), call: (id, on) => send({ op: 'call', id: num(id), on: !!on }),
  voice: (id, d) => { if (!link || link.sock.destroyed || link.sock.writableLength > 1 << 18) return; const h = Buffer.alloc(5); h[0] = 1; h.writeUInt32BE(num(id), 1); link.f.write(Buffer.concat([h, Buffer.from(d)])); },
};
