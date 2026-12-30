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
