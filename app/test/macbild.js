// Mac-Hilfsprogramm mit Testbild prüfen: node test/macbild.js <Programm> <Ausgabedatei>
const { spawn } = require('child_process'); const fs = require('fs'); const assert = require('assert'); const [,, exe, file] = process.argv;
(async () => {
  for (const codecs of [1, 3]) {
    const p = spawn(exe, { stdio: ['pipe', 'pipe', 'inherit'] }); p.stdin.write(`${JSON.stringify({ x: 0, y: 0, w: 1, h: 1, codecs, test: true })}\n`); let b = Buffer.alloc(0); const l = []; let first = 0; const t0 = Date.now();
    p.stdin.on('error', () => {}); p.stdout.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length >= 10 && b.length >= 10 + b.readUInt32BE(0)) { const n = b.readUInt32BE(0); l.push({ codec: b[4], fl: b[5], w: b.readUInt16BE(6), h: b.readUInt16BE(8), data: Buffer.from(b.subarray(10, 10 + n)) }); b = b.subarray(10 + n); first = first || Date.now(); setTimeout(() => p.stdin.write('ack\n'), 15); if (l.length === 100) p.stdin.write('key\n'); } });
    for (let i = 0; i < 150 && l.length < 130; i++) await new Promise((r) => setTimeout(r, 100)); const dauer = (Date.now() - first) / 1000; p.stdin.write('ende\n'); await new Promise((r) => p.on('exit', r));
    assert(l.length, 'keine Ausgabe'); assert(l[0].codec, l[0].data.toString()); const s = { codec: l[0].codec === 2 ? 'H.265' : 'H.264', hw: !!(l[0].fl & 4), bilder: l.length, ersteNach: first - t0, schluessel: l.filter((x) => x.fl & 1).length, mbit: +(l.reduce((a, x) => a + x.data.length, 0) * 8 / dauer / 1e6).toFixed(1) };
    const { codecString } = await import('../ui/video.js'); s.kennung = codecString(l[0].data, l[0].codec); s.kopf = l[0].data.subarray(0, 60).toString('hex');
    console.log(JSON.stringify(s)); assert.match(s.kennung, /^(avc1\.64|hvc1\.1\.6\.L)/); assert.equal(l[0].fl & 3, 3); assert(l.length > 100, 'zu wenig Bilder'); assert(s.schluessel >= 2 && s.schluessel <= 3, 'Schlüsselbild auf Wunsch'); fs.writeFileSync(`${file}.${l[0].codec === 2 ? 'h265' : 'h264'}`, Buffer.concat(l.map((x) => x.data)));
  }
  for (const test of [true, false]) { // Ton: erst Testton, dann echte Aufnahme
    const p = spawn(exe, { stdio: ['pipe', 'pipe', 'inherit'] }); p.stdin.on('error', () => {}); p.stdin.write(`{"x":0,"y":0,"w":1,"h":1,"codecs":0,"audio":true,"test":${test}}\n`); let b = Buffer.alloc(0); p.stdout.on('data', (d) => { b = Buffer.concat([b, d]); }); if (!test) { await new Promise((r) => setTimeout(r, 1500)); spawn('afplay', ['/System/Library/Sounds/Submarine.aiff'], { stdio: 'inherit' }); } await new Promise((r) => setTimeout(r, 4000)); p.kill();
    let n = 0; let peak = 0; let rate = 0; let text = ''; while (b.length >= 10 && b.length >= 10 + b.readUInt32BE(0)) { const k = 10 + b.readUInt32BE(0); if (b[4] === 3) { rate = b.readUInt16BE(6); for (let i = 10; i + 1 < k; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i))); n += (k - 10) / 4; } else text = b.subarray(10, k).toString(); b = b.subarray(k); }
    console.log(test ? 'Testton' : 'Tonaufnahme', JSON.stringify({ werte: n, peak, rate, text })); if (test) assert(n > 100000 && peak > 12000 && rate === 48000); else assert(text || n, 'weder Ton noch Hinweis');
  }
  // Echte Aufnahme: ohne Erlaubnis muss ein verständlicher Hinweis kommen
  const p = spawn(exe, { stdio: ['pipe', 'pipe', 'inherit'] }); p.stdin.write('{"x":0,"y":0,"w":1,"h":1,"codecs":3}\n'); let b = Buffer.alloc(0); p.stdout.on('data', (d) => { b = Buffer.concat([b, d]); }); await new Promise((r) => setTimeout(r, 5000)); p.kill(); console.log('Aufnahme:', b[4] ? `Bild ${b.readUInt16BE(6)}x${b.readUInt16BE(8)}, Codec ${b[4]}, ${b.length} Bytes` : b.subarray(10).toString()); assert(b.length > 10); console.log('ok Mac-Hilfsprogramm'); process.exit(0);
})().catch((e) => { console.error('FEHLER', e.message); process.exit(1); });
