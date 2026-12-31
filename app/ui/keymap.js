// Ordnet Sondertasten je nach Gerät hier (client) und dort (target) zu. Reine Logik, damit testbar.
// Bildschirmfreigabe von Apple: Alt_L = Command, Meta_L = Option.
const K = { ctrl: [0xffe3, 0xffe4], alt: [0xffe9, 0xffea], sup: [0xffeb, 0xffec], meta: [0xffe7, 0xffe8] };
const PHYS = { ControlLeft: ['ctrl', 0], ControlRight: ['ctrl', 1], AltLeft: ['alt', 0], AltRight: ['alt', 1], MetaLeft: ['sup', 0], MetaRight: ['sup', 1], OSLeft: ['sup', 0], OSRight: ['sup', 1] };
export function macKeys(swap) { return { cmd: swap ? 0xffeb : 0xffe9, option: swap ? 0xffe9 : 0xffe7 }; }
// Ergebnis: Keysym oder 0 (nicht senden)
export function mapKey(keysym, code, { clientMac, targetMac, ctrlCmd, swapCmd }) {
  const p = PHYS[code]; if (!p) return keysym; const [role, r] = p; const altGr = keysym === 0xfe03 || keysym === 0xff7e;
  if (targetMac) {
    const m = macKeys(swapCmd);
    if (clientMac) return role === 'ctrl' ? K.ctrl[r] : role === 'sup' ? m.cmd : m.option;
    if (altGr) return 0; // AltGr+Q usw. kommt bereits als fertiges Zeichen an
    if (role === 'ctrl') return ctrlCmd ? m.cmd : K.ctrl[r];
    if (role === 'sup') return ctrlCmd ? K.ctrl[0] : m.cmd;
    return m.option;
  }
  if (clientMac) {
    if (role === 'sup') return ctrlCmd ? K.ctrl[0] : K.sup[0];
    if (role === 'alt') return 0; // Option bildet am Mac Zeichen (Option+L = @); die kommen fertig an
    return K.ctrl[r];
  }
  if (altGr) return keysym; return K[role][r];
}
export function charKeysym(ch) { const c = ch.codePointAt(0); if (ch === '\n') return 0xff0d; if (ch === '\t') return 0xff09; return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) ? c : c > 0xff ? 0x01000000 | c : 0; }

// Lage der Tasten (Tastencode Satz 1, 0xE0.. = erweitert): damit wirkt eine PC-Tastatur wie direkt angesteckt.
const row = (first, names) => names.split(' ').map((n, i) => [n, first + i]);
const SCAN = Object.fromEntries([
  ['Escape', 0x01], ...row(0x02, 'Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab'),
  ...row(0x10, 'KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft'), ...row(0x1e, 'KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash'),
  ...row(0x2c, 'KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock'), ...row(0x3b, 'F1 F2 F3 F4 F5 F6 F7 F8 F9 F10'), ['NumLock', 0x45], ['ScrollLock', 0x46],
  ...row(0x47, 'Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal'), ['IntlBackslash', 0x56], ['F11', 0x57], ['F12', 0x58], ['NumpadEqual', 0x59], ...row(0x64, 'F13 F14 F15 F16 F17 F18 F19 F20'),
  ['IntlRo', 0x73], ['IntlYen', 0x7d], ['NumpadComma', 0x7e], ['NumpadEnter', 0xe01c], ['ControlRight', 0xe01d], ['NumpadDivide', 0xe035], ['PrintScreen', 0xe037], ['AltRight', 0xe038], ['Pause', 0xe11d],
  ['Home', 0xe047], ['ArrowUp', 0xe048], ['PageUp', 0xe049], ['ArrowLeft', 0xe04b], ['ArrowRight', 0xe04d], ['End', 0xe04f], ['ArrowDown', 0xe050], ['PageDown', 0xe051], ['Insert', 0xe052], ['Delete', 0xe053],
  ['MetaLeft', 0xe05b], ['MetaRight', 0xe05c], ['OSLeft', 0xe05b], ['OSRight', 0xe05c], ['ContextMenu', 0xe05d], ['AudioVolumeMute', 0xe020], ['AudioVolumeDown', 0xe02e], ['AudioVolumeUp', 0xe030], ['MediaPlayPause', 0xe022], ['MediaStop', 0xe024], ['MediaTrackNext', 0xe019], ['MediaTrackPrevious', 0xe010], ['BrowserBack', 0xe06a], ['BrowserForward', 0xe069],
]);
// macOS meldet diese Tasten einer PC-Tastatur unter anderem Namen
const FROM_MAC = { F13: 'PrintScreen', F14: 'ScrollLock', F15: 'Pause', Help: 'Insert' };
// Wer am Mac Strg und Cmd getauscht hat, meint mit der Taste „Strg“ trotzdem Strg: hier zurücktauschen
const SWAP = { ControlLeft: 'MetaLeft', ControlRight: 'MetaRight', MetaLeft: 'ControlLeft', MetaRight: 'ControlRight', OSLeft: 'ControlLeft', OSRight: 'ControlRight' };
export function scancode(code, key, clientMac, swap) {
  if (swap) code = SWAP[code] || code;
  if (clientMac) {
    code = FROM_MAC[code] || code;
    // Je nach erkannter Bauart vertauscht macOS die Taste links von der 1 mit der neben der linken Umschalttaste
    if (code === 'Backquote' || code === 'IntlBackslash') { if ('<>|'.includes(key)) code = 'IntlBackslash'; else if (key === 'Dead' || '^°`~'.includes(key)) code = 'Backquote'; }
  }
  return SCAN[code] || 0;
}
// Radbewegungen in Windows-Einheiten (120 = eine Raste). Bei einer Maus mit Rasten meldet der Mac je Raste nur
// Vielfache von 4,000244 Bildpunkten: Jede Raste zählt voll. Seitlich gibt es immer ganze Rasten, denn viele
// Windows-Programme übergehen dort kleinere Werte; senkrecht darf es fein sein (Trackpad).
const TICK = 4.000244140625;
export class Wheel {
  constructor(mac) { this.mac = mac; this.x = 0; this.y = 0; }
  add(dx, dy, mode = 0) {
    const f = (mode === 1 ? 40 : mode === 2 ? 800 : 1) * 1.2; const lim = (v) => Math.max(-32000, Math.min(32000, v));
    const notch = (d) => this.mac && mode === 0 && d !== 0 && !Number.isInteger(d) && Math.abs(d / TICK - Math.round(d / TICK)) < 1e-6 ? Math.sign(d) * 120 * Math.max(1, Math.round(Math.abs(d) / 40)) : 0;
    let x = notch(dx); let y = -notch(dy);
    if (!x && dx) { if (dx * this.x < 0) this.x = 0; this.x += dx * f * (this.mac ? 2.5 : 1); x = Math.trunc(this.x / 120) * 120; this.x -= x; }
    if (!y && dy) { if (dy * this.y > 0) this.y = 0; this.y -= dy * f; y = Math.abs(this.y) < 20 ? 0 : Math.trunc(this.y); this.y -= y; }
    return [lim(x), lim(y)];
  }
}
