// Schreibt eine Tondatei mit Pegel 0,5 und 440 Hz, als Ersatz für ein Spiel:  node test/ton.js <Datei> <Sekunden>
const [,, file, sec] = process.argv; const n = 48000 * Number(sec); const b = Buffer.alloc(44 + n * 2);
b.write('RIFF'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(16000 * Math.sin(i * 2 * Math.PI * 440 / 48000)), 44 + i * 2);
require('fs').writeFileSync(file, b);
