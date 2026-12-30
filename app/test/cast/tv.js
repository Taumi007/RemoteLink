// Nachgestellter Google-Cast-Fernseher: Steuerung hier, Bild und Ton prüft Googles eigener Empfängercode (castrecv)
const tls = require('tls'); const dgram = require('dgram'); const fs = require('fs'); const { spawn, execFileSync } = require('child_process'); const dns = require('dns-packet');
const { encode, decode, MIRROR } = require('../../src/gcast');
async function castTv(recv, out, loss = 0) {
  const tv = { running: false, dropped: 0, passed: 0, errs: '', stats: [] };
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${out}/k.pem`, '-out', `${out}/c.pem`, '-days', '2', '-subj', '/CN=tv'], { stdio: 'ignore' });
  const p = spawn(recv, [], { cwd: out }); const { stats } = tv; let sock = null; 
  require('readline').createInterface({ input: p.stderr }).on('line', (l) => { if (l.startsWith('STAT ')) stats.push(JSON.parse(l.slice(5))); else if (l) { tv.errs += `${l}\n`; } });
  // UDP-Vermittler mit Paketverlust in beide Richtungen
  let target = 0; let back = null; const outer = dgram.createSocket('udp4'); const inner = dgram.createSocket('udp4'); await new Promise((r) => outer.bind(0, '127.0.0.1', r)); await new Promise((r) => inner.bind(0, '127.0.0.1', r)); inner.setRecvBufferSize(4 << 20); outer.setRecvBufferSize(4 << 20); inner.setSendBufferSize(4 << 20);
  outer.on('message', (b, r) => { back = r; if (Math.random() < loss) { tv.dropped++; return; } tv.passed++; inner.send(b, target, '127.0.0.1'); }); inner.on('message', (b) => { if (Math.random() >= loss) outer.send(b, back.port, back.address); });
  const status = () => ({ type: 'RECEIVER_STATUS', status: { applications: tv.running ? [{ appId: MIRROR, sessionId: 'S1', transportId: 'T1' }] : [], volume: { level: 1 } } });
  const send = (src, ns, o) => sock.write(encode(src, 'sender-0', ns, JSON.stringify(o)));
  let line = ''; p.stdout.on('data', (d) => { line += d; let i; while ((i = line.indexOf('\n')) >= 0) { const [ns, m] = line.slice(0, i).split('\t'); line = line.slice(i + 1); const j = JSON.parse(m); if (j.answer) { target = j.answer.udpPort; j.answer.udpPort = outer.address().port; } send('T1', ns, j); } });
  const srv = tls.createServer({ key: fs.readFileSync(`${out}/k.pem`), cert: fs.readFileSync(`${out}/c.pem`) }, (s) => {
    sock = s; let b = Buffer.alloc(0); s.on('error', () => {});
    s.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length > 4 && b.length >= 4 + b.readUInt32BE(0)) { const n = b.readUInt32BE(0); const m = decode(b.subarray(4, 4 + n)); b = b.subarray(4 + n); const j = JSON.parse(m.text); if (j.type === 'LAUNCH') { tv.running = true; send('receiver-0', m.ns, { ...status(), requestId: j.requestId }); } else if (j.type === 'STOP') { tv.running = false; } else if (m.ns.endsWith('webrtc')) p.stdin.write(`${m.ns}\t${m.text}\n`); else if (j.type === 'PING') send('receiver-0', m.ns, { type: 'PONG' }); } });
  }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return Object.assign(tv, { port: srv.address().port, stat: async () => { stats.length = 0; p.stdin.write('stat\n'); await new Promise((r) => setTimeout(r, 200)); return stats.slice(); }, key: () => p.stdin.write('key\n'), kill: () => p.kill(), quit: () => { tv.running = false; send('receiver-0', 'urn:x-cast:com.google.cast.receiver', status()); } });
}
// Antwortet auf die Suche im Netz wie ein echtes Gerät
function announce(mdnsPort, name, port) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }); s.on('error', () => {}); s.bind(mdnsPort, () => { s.addMembership('224.0.0.251', '127.0.0.1'); });
  s.on('message', (b, r) => { const q = dns.decode(b); if (!q.questions.some((x) => x.name === '_googlecast._tcp.local')) return; const full = 'Chromecast-abc._googlecast._tcp.local'; s.send(dns.encode({ type: 'response', id: q.id, answers: [{ type: 'PTR', name: '_googlecast._tcp.local', data: full }], additionals: [{ type: 'SRV', name: full, data: { target: 'abc.local', port } }, { type: 'TXT', name: full, data: ['id=abc123', `fn=${name}`, 'md=55OLED804/12', 'ca=201221'] }, { type: 'A', name: 'abc.local', data: '127.0.0.1' }] }), r.port, r.address); }); return s;
}
module.exports = { castTv, announce };
