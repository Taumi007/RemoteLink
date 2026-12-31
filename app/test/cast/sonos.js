// Nachgestelltes Sonos-System (127.0.0.3 und 127.0.0.4): beantwortet Suche und Steuerung und holt den Ton selbst ab
const http = require('http'); const dgram = require('dgram'); const e = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); const u = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
exports.sonos = async (ssdp) => {
  const mk = (ip) => ({ ip, uri: 'x-rincon-queue:RINCON_A#0', meta: '', state: 'PLAYING', track: 3, time: '0:01:23', bytes: 0, calls: [], deaf: false }); const box = { a: mk('127.0.0.3'), b: mk('127.0.0.4') }; Object.assign(box.b, { uri: '', state: 'STOPPED' });
  const m = (id, ip, name, x = '') => `<ZoneGroupMember UUID="${id}" Location="http://${ip}:1400/xml/device_description.xml" ZoneName="${name}" ${x}/>`;
  const topo = `<ZoneGroupState><ZoneGroups><ZoneGroup Coordinator="RINCON_A" ID="RINCON_A:1">${m('RINCON_C', '127.0.0.5', 'Küche &amp; Bar')}${m('RINCON_A', '127.0.0.3', 'Wohnzimmer')}${m('RINCON_S', '127.0.0.6', 'Wohnzimmer', 'Invisible="1"')}</ZoneGroup><ZoneGroup Coordinator="RINCON_B" ID="RINCON_B:2">${m('RINCON_B', '127.0.0.4', 'Bad')}</ZoneGroup><ZoneGroup Coordinator="RINCON_X" ID="x">${m('RINCON_X', '8.8.8.8', 'Fremd')}</ZoneGroup></ZoneGroups><VanishedDevices></VanishedDevices></ZoneGroupState>`;
  for (const s of Object.values(box)) {
    const end = () => { if (s.req) { s.req.destroy(); s.req = null; } };
    const srv = http.createServer(async (q, r) => {
      let b = ''; for await (const d of q) b += d; const act = String(q.headers.soapaction).replace(/"/g, '').split('#')[1]; const arg = (n) => u((new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(b) || [])[1] || ''); let o = {};
      if (act === 'GetZoneGroupState') o = { ZoneGroupState: topo }; else if (act === 'GetMediaInfo') o = { CurrentURI: s.uri, CurrentURIMetaData: s.meta }; else if (act === 'GetTransportInfo') o = { CurrentTransportState: s.state }; else if (act === 'GetPositionInfo') o = { Track: s.track, RelTime: s.time };
      else { s.calls.push([act, arg('CurrentURI') || arg('Target')]); if (act === 'SetAVTransportURI') { end(); s.uri = arg('CurrentURI'); s.meta = arg('CurrentURIMetaData'); s.state = 'STOPPED'; } else if (act === 'Seek') { if (arg('Unit') === 'TRACK_NR') s.track = Number(arg('Target')); else s.time = arg('Target'); } else if (act === 'Stop') { end(); s.state = 'STOPPED'; } else if (act === 'Play') { s.state = 'PLAYING';
        if (/^(x-rincon-mp3radio|http):/.test(s.uri)) { s.state = 'TRANSITIONING'; s.bytes = 0; s.data = Buffer.alloc(0); if (s.deaf) setTimeout(() => { s.state = 'STOPPED'; }, 300); else { s.req = http.get(s.uri.replace('x-rincon-mp3radio:', 'http:'), { localAddress: s.ip }, (x) => { s.status = x.statusCode; if (x.statusCode === 200) s.state = 'PLAYING'; else s.state = 'STOPPED'; x.on('data', (d) => { s.bytes += d.length; if (s.data.length < 2e6) s.data = Buffer.concat([s.data, d]); }); x.on('error', () => {}); }); s.req.on('error', () => {}); } } } }
      r.writeHead(200, { 'content-type': 'text/xml' }); r.end(`<s:Envelope xmlns:s="x"><s:Body><u:${act}Response xmlns:u="y">${Object.entries(o).map(([k, v]) => `<${k}>${e(v)}</${k}>`).join('')}</u:${act}Response></s:Body></s:Envelope>`);
    }); await new Promise((r) => srv.listen(1400, s.ip, r));
  }
  const d = dgram.createSocket({ type: 'udp4', reuseAddr: true }); d.bind(ssdp, () => d.addMembership('239.255.255.250', '127.0.0.1')); const out = dgram.createSocket('udp4'); out.bind(0, '127.0.0.3');
  d.on('message', (b, r) => { if (/M-SEARCH[\s\S]*ZonePlayer:1/.test(b)) out.send('HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.3:1400/xml/device_description.xml\r\nSERVER: Linux UPnP/1.0 Sonos/80.1\r\nST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n', r.port, r.address); });
  return box;
};
