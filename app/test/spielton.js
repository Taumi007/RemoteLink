#!/usr/bin/env node
// Nachgemachter Spielton für Tests: 440 Hz wie vom Server-Programm der App, bis die Eingabe schließt
let n = 0; const t0 = Date.now(); setInterval(() => { const due = Math.floor((Date.now() - t0) * 48); const b = Buffer.alloc((due - n) * 4); for (let i = 0; n < due; n++, i += 4) { const v = Math.round(Math.sin(n * 0.0576) * 8000); b.writeInt16LE(v, i); b.writeInt16LE(v, i + 2); } process.stdout.write(b); }, 10); process.stdin.on('end', () => process.exit(0)); process.stdin.resume(); process.stdout.on('error', () => process.exit(0));
