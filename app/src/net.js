'use strict';
// Suchen, Aufwecken und verständliche Fehlerdiagnose
const net = require('net'); const dgram = require('dgram'); const os = require('os'); const dns = require('dns').promises;
const A = require('./link');

const portOf = (c) => Number(c.port) || (c.type === 'windows' ? A.DEFAULT_PORT : 5900);

function explain(e, c) {
  const p = portOf(c); const srv = c.type === 'windows' ? 'RemoteLink („Dieser PC“ → Freigabe einschalten)' : c.type === 'mac' ? 'die Bildschirmfreigabe (Systemeinstellungen → Allgemein → Teilen)' : 'der VNC-Server';
  switch (e && e.code) {
    case 'ENOTFOUND': case 'EAI_AGAIN': case 'EAI_NODATA': return `Der Name „${c.host}“ wurde im Netzwerk nicht gefunden. Schreibweise prüfen oder statt des Namens die IP-Adresse eintragen. Über VPN funktionieren Namen oft nicht.`;
    case 'ECONNREFUSED': return `Das Gerät ist erreichbar, aber auf Port ${p} antwortet nichts. Dort ist vermutlich ${srv} nicht eingeschaltet.`;
    case 'ETIMEDOUT': return `Keine Antwort von ${c.host}. Ist das Gerät eingeschaltet und wach? Bist du im selben Netz oder mit dem VPN verbunden? Auch eine Firewall kann Port ${p} blockieren.`;
    case 'EHOSTUNREACH': case 'ENETUNREACH': case 'EHOSTDOWN': if (process.platform === 'darwin') return `${c.host} ist von hier aus nicht erreichbar. Klappt ein Ping im Terminal trotzdem, sperrt macOS den Zugriff: Systemeinstellungen → Datenschutz & Sicherheit → Lokales Netzwerk, dort RemoteLink aus- und wieder einschalten und die App neu starten. Fehlt es in der Liste, das Programm in den Ordner „Programme“ legen, alte Fassungen löschen und den Mac neu starten.`;
      return `${c.host} ist von hier aus nicht erreichbar. Netzwerk bzw. VPN prüfen.`;
    case 'ECONNRESET': case 'closed': return 'Die Gegenstelle hat die Verbindung sofort beendet.';
    default: if (/SSL|TLS|EPROTO|wrong version/i.test(`${e && e.code} ${e && e.message}`)) return `Auf Port ${p} läuft ein anderes Programm, nicht RemoteLink.`;
      return (e && e.message) || 'Unbekannter Fehler';
  }
}

function tcp(host, port, timeout = 6000) {
  return new Promise((res, rej) => {
    const s = net.connect({ host, port, autoSelectFamily: true });
    const t = setTimeout(() => { s.destroy(); rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); }, timeout);
    s.once('connect', () => { clearTimeout(t); s.setNoDelay(true); s.setKeepAlive(true, 15000); res(s); });
    s.once('error', (e) => { clearTimeout(t); rej(e.errors ? e.errors[0] : e); });
  });
}

// Liest die angebotenen Anmeldearten eines VNC-Servers
async function rfbProbe(host, port) {
  const s = await tcp(host, port);
  try {
    return await new Promise((res, rej) => {
      let b = Buffer.alloc(0); let sent = false;
      s.setTimeout(6000, () => rej(Object.assign(new Error('timeout'), { code: 'protocol' })));
      s.on('error', rej); s.on('close', () => rej(new A.RemoteError('closed', 'getrennt')));
      s.on('data', (d) => {
        b = Buffer.concat([b, d]);
        if (!sent && b.length >= 12) {
          if (b.toString('latin1', 0, 4) !== 'RFB ') return rej(new A.RemoteError('protocol', 'Dort antwortet kein VNC-Server.'));
          sent = true; s.write('RFB 003.008\n');
        }
        if (sent && b.length > 12) {
          const n = b[12];
          if (n === 0 && b.length >= 17) { const l = b.readUInt32BE(13); if (b.length >= 17 + l) rej(new A.RemoteError('remote', `Der Server lehnt ab: ${b.toString('utf8', 17, 17 + l)}`)); } else if (n > 0 && b.length >= 13 + n) res([...b.subarray(13, 13 + n)]);
        }
        return undefined;
      });
    });
  } finally { s.destroy(); }
}

// Antwortet am gefragten Port niemand, ist die Verbindung oft mit der falschen Art angelegt. Dann sagen, was dort wirklich läuft.
// is: die richtige Art, wenn sie feststeht
async function why(e, c, vnc = 5900, own = A.DEFAULT_PORT) {
  const hint = explain(e, c); if (!e || !['ECONNREFUSED', 'ETIMEDOUT'].includes(e.code)) return { hint };
  const soon = (p) => Promise.race([p.catch(() => null), new Promise((r) => setTimeout(r, 2500, null))]); const p = portOf(c);
  const [types, pc] = await Promise.all([c.type === 'windows' || p !== vnc ? soon(rfbProbe(c.host, vnc)) : null, c.type !== 'windows' ? soon(A.peek(c.host, own, 2500)) : null]);
  if (types && types.includes(30)) return c.type === 'mac' ? { hint: `Der Mac antwortet auf Port ${vnc}, eingetragen ist aber ${p}. Bitte das Feld „Port“ leeren.`, is: 'mac' } : { hint: `Das ist ein Mac, die Verbindung ist aber als „${c.type === 'windows' ? 'Windows-PC' : 'Anderer VNC-Server'}“ angelegt. Bitte beim Bearbeiten die Art auf „Mac“ stellen und Benutzername und Passwort des Mac eintragen.`, is: 'mac' };
  if (pc) return { hint: 'Das ist ein Windows-PC mit RemoteLink, die Verbindung ist aber anders angelegt. Bitte beim Bearbeiten die Art auf „Windows-PC“ stellen.', is: 'windows' };
  return { hint: c.type === 'windows' ? `${hint} Ist es ein Mac, beim Bearbeiten die Art auf „Mac“ stellen.` : hint };
}

async function diagnose(c, password, sshTest) {
  const steps = []; const add = (label, ok, hint) => { steps.push({ label, ok, hint }); return ok; };
  try {
    if (!net.isIP(c.host)) { const r = await dns.lookup(c.host); add(`Name gefunden (${r.address})`, true); }
  } catch (e) { add('Name im Netzwerk finden', false, explain(e, c)); return steps; }
  try { (await tcp(c.host, portOf(c))).destroy(); add(`Gerät erreichbar (Port ${portOf(c)})`, true); } catch (e) { const w = await why(e, c); add('Gerät erreichen', false, w.hint); steps[steps.length - 1].is = w.is; return steps; }
  if (c.type === 'windows') {
    try { const t = await A.open({ host: c.host, port: portOf(c), password, fp: c.fp }, 'test'); t.sock.destroy(); add('Passwort stimmt, Verbindung verschlüsselt', true); add(`${t.info.monitors.length} Monitor(e) gefunden`, true); } catch (e) { add('Anmeldung', false, explain(e, c)); }
    return steps;
  }
  try {
    const types = await rfbProbe(c.host, portOf(c)); add('VNC-Server antwortet', true);
    const known = [1, 2, 6, 16, 19, 22, 30, 113];
    if (!types.some((t) => known.includes(t))) add('Anmeldeart', false, `Der Server bietet nur Anmeldearten an, die dieses Programm nicht kennt (${types.join(', ')}).`);
    else if (c.type === 'mac' && !types.includes(30)) add('Mac-Anmeldung', false, 'Der Mac bietet keine Anmeldung mit Benutzer und Passwort an. In der Bildschirmfreigabe unter (i) den Zugriff für deinen Benutzer erlauben.');
    else add('Anmeldeart wird unterstützt', true);
  } catch (e) { add('VNC-Server', false, explain(e, c)); return steps; }
  if (c.ssh && sshTest) {
    try { await sshTest(); add(c.type === 'mac' ? 'SSH bereit: Bild und Tastatur verschlüsselt, Dateien und Zwischenablage' : 'Dateien und Zwischenablage (SSH) bereit', true); } catch (e) { add('Dateien und Zwischenablage (SSH)', false, e.message); }
  }
  return steps;
}

const v4 = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
const broadcast = (i) => { const a = i.address.split('.').map(Number); const m = i.netmask.split('.').map(Number); return a.map((x, k) => (x & m[k]) | (~m[k] & 255)).join('.'); };

function discover(ms = 1800) {
  const found = new Map(); const own = new Set(v4().map((i) => i.address));
  return new Promise((res) => {
    const s = dgram.createSocket('udp4'); s.on('error', () => {});
    s.on('message', (b, r) => {
      try { const m = JSON.parse(b.toString('utf8')); if (m.app === 'remotelink' && !own.has(r.address)) found.set(`a${r.address}`, { type: 'windows', name: String(m.name).slice(0, 60), host: r.address, port: Number(m.port) || A.DEFAULT_PORT }); } catch { /* fremdes Paket */ }
    });
    s.bind(0, () => {
      try { s.setBroadcast(true); } catch { /* egal */ }
      const send = () => { for (const a of new Set([...v4().map(broadcast), '255.255.255.255'])) s.send('REMOTELINK?', A.DEFAULT_PORT, a, () => {}); };
      send(); setTimeout(send, 500);
    });
    // Macs melden ihre Bildschirmfreigabe per Bonjour
    let m;
    try {
      m = require('multicast-dns')(); m.on('error', () => {});
      m.on('response', (p, r) => {
        const all = [...p.answers, ...p.additionals];
        for (const a of all) if (a.type === 'PTR' && a.name === '_rfb._tcp.local' && !own.has(r.address)) {
          const srv = all.find((x) => x.type === 'SRV' && x.name === a.data);
          found.set(`m${r.address}`, { type: 'mac', name: String(a.data).replace(/\._rfb\._tcp\.local$/, '').slice(0, 60), host: r.address, port: srv ? srv.data.port : 5900 });
        }
      });
      m.query([{ name: '_rfb._tcp.local', type: 'PTR' }]);
    } catch { m = null; }
    setTimeout(() => { try { s.close(); } catch { /* zu */ } try { if (m) m.destroy(); } catch { /* zu */ } res([...found.values()]); }, ms);
  });
}

function wake(macs) {
  return new Promise((res) => {
    const s = dgram.createSocket('udp4'); s.on('error', () => res());
    s.bind(0, () => {
      s.setBroadcast(true);
      for (const mac of macs) {
        const b = Buffer.from(mac.replace(/[^0-9a-f]/gi, ''), 'hex'); if (b.length !== 6) continue;
        const pkt = Buffer.concat([Buffer.alloc(6, 255), ...Array(16).fill(b)]);
        for (const a of new Set([...v4().map(broadcast), '255.255.255.255'])) s.send(pkt, 9, a, () => {});
      }
      setTimeout(() => { s.close(); res(); }, 300);
    });
  });
}

module.exports = { explain, why, tcp, diagnose, discover, wake, portOf, addresses: () => v4().map((i) => ({ address: i.address, name: Object.entries(os.networkInterfaces()).find(([, l]) => l.some((x) => x.address === i.address))[0] })) };
