// Controller (DualSense, Xbox …) dieses Geräts an den anderen PC melden. Dort erscheint ein Xbox-Controller.
// Zustand: Tasten (2 Byte), Trigger (1+1), Sticks LX LY RX RY (je 2, nach oben positiv).
const BITS = [0x1000, 0x2000, 0x4000, 0x8000, 0x100, 0x200, 0, 0, 0x20, 0x10, 0x40, 0x80, 1, 2, 4, 8, 0x400, 0x20]; // 17: Touchpad-Klick wie „Zurück“
export function padState(g) {
  const b = new DataView(new ArrayBuffer(12)); let m = 0; g.buttons.forEach((x, i) => { if (x.pressed && BITS[i]) m |= BITS[i]; }); b.setUint16(0, m);
  b.setUint8(2, Math.round((g.buttons[6]?.value || 0) * 255)); b.setUint8(3, Math.round((g.buttons[7]?.value || 0) * 255));
  for (let i = 0; i < 4; i++) { const v = Math.max(-1, Math.min(1, g.axes[i] || 0)) * (i % 2 ? -1 : 1); b.setInt16(4 + 2 * i, Math.round(v * 32767)); } return new Uint8Array(b.buffer);
}
const NONE = new Uint8Array(12);
export class Pads {
  // send(Uint8Array) schickt an den Server, note(text) zeigt einen Hinweis
  constructor(send, note) { this.send = send; this.note = note; this.slots = new Map(); this.odd = new Set(); this.active = true; this.t = setInterval(() => this.poll(), 4); }
  poll() {
    const here = this.active && document.hasFocus(); const seen = new Set();
    for (const g of navigator.getGamepads()) {
      if (!g || !g.connected) continue; if (g.mapping !== 'standard') { if (!this.odd.has(g.id)) { this.odd.add(g.id); this.note(`„${g.id}“ hat eine unbekannte Tastenbelegung und wird nicht übertragen.`); } continue; }
      seen.add(g.index); let s = this.slots.get(g.index); if (!s) { const used = [...this.slots.values()].map((x) => x.n); const n = [0, 1, 2, 3].find((x) => !used.includes(x)); if (n === undefined) continue; s = { n, last: '', at: 0 }; this.slots.set(g.index, s); this.note(`Controller verbunden: ${g.id.replace(/\s*\(.*/, '')}`); }
      const d = here ? padState(g) : NONE; const k = d.join(); const t = performance.now(); if (k !== s.last || t - s.at > 1000) { s.last = k; s.at = t; this.send(new Uint8Array([2, s.n, ...d])); }
    }
    for (const [i, s] of this.slots) if (!seen.has(i)) { this.slots.delete(i); this.send(new Uint8Array([3, s.n])); }
  }
  rumble([n, big, small]) {
    const e = [...this.slots].find(([, s]) => s.n === n); const a = e && navigator.getGamepads()[e[0]]?.vibrationActuator; if (!a) return;
    if (big || small) a.playEffect('dual-rumble', { duration: 5000, strongMagnitude: big / 255, weakMagnitude: small / 255 }).catch(() => {}); else a.reset().catch(() => {});
  }
  stop() { clearInterval(this.t); for (const s of this.slots.values()) this.send(new Uint8Array([3, s.n])); this.slots.clear(); }
}
