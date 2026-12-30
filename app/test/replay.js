// Tut so, als wäre es der RemoteLink-Server: spielt einen aufgezeichneten Videostrom in Echtzeit ab
const http = require('http'); const fs = require('fs'); const crypto = require('crypto');
const frame = (d, text) => { const h = Buffer.alloc(d.length < 126 ? 2 : d.length < 65536 ? 4 : 10); h[0] = text ? 0x81 : 0x82; if (h.length === 2) h[1] = d.length; else if (h.length === 4) { h[1] = 126; h.writeUInt16BE(d.length, 2); } else { h[1] = 127; h.writeUInt32BE(d.length, 6); } return Buffer.concat([h, d]); };
function replay(file, { onKey, startOnKey } = {}) {
  const rec = fs.readFileSync(file); const msgs = []; for (let o = 0; o < rec.length;) { const n = rec.readUInt32BE(o + 4); msgs.push({ ms: rec.readUInt32BE(o), text: rec[o + 8] === 1, d: rec.subarray(o + 9, o + 9 + n) }); o += 9 + n; }
  const r = { last: null }; const srv = http.createServer((q, s) => s.end());
  srv.on('upgrade', (q, s) => {
    s.setNoDelay(true); s.on('error', () => {}); s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    let begun = false; const begin = () => { if (begun) return; begun = true; const t0 = Date.now(); for (const m of msgs) setTimeout(() => s.destroyed || s.write(frame(m.d, m.text)), Math.max(0, t0 + m.ms - Date.now())); }; if (!startOnKey) begin(); let b = Buffer.alloc(0);
    s.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length > 5) { let n = b[1] & 127; let o = 2; if (n === 126) { n = b.readUInt16BE(2); o = 4; } if (b.length < o + 4 + n) return; const k = b.subarray(o, o + 4); const p = Buffer.from(b.subarray(o + 4, o + 4 + n)).map((x, i) => x ^ k[i % 4]); if ((b[0] & 15) === 1) { const j = JSON.parse(p); if (j.key) { begin(); if (onKey) onKey(); } else r.last = j; } b = b.subarray(o + 4 + n); } });
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res(Object.assign(r, { port: srv.address().port }))));
}
module.exports = { replay };
