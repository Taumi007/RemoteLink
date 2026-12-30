// H.264-Übertragung mit Ton von der App zum Ersatz-Fernseher (Linux: DISPLAY=App, TVDISPLAY=Fernseher)
//   node test/e2e-video.js <port> <cfg> <Testserver> <Ordner>
const { _electron } = require(process.env.PW); const { launch, until } = require('./e2e-lib'); const { spawn, execFileSync } = require('child_process'); const fs = require('fs'); const path = require('path'); const assert = require('assert');
const [,, port, cfg, server, out] = process.argv; process.env.SRVPORT = port; process.env.REMOTELINK_TEST_TONE = '1';
(async () => {
  const c = JSON.parse(fs.readFileSync(cfg)); c.port = +port; const cf = path.join(out, 'v.json'); fs.writeFileSync(cf, JSON.stringify(c)); let log = '';
  const srv = spawn(server, [cf]); srv.stderr.on('data', (d) => { log += d; }); process.on('exit', () => srv.kill());
  const { app, home } = await launch([]); app.process().stdout.on('data', (d) => { if (/Aufnahme/.test(d)) console.log(String(d).trim()); });
  const page = `data:text/html,<body style="margin:0;background:black"><canvas id=c width=1900 height=1000></canvas><script>const x=c.getContext('2d');let n=0;(function f(){n++;x.fillStyle='hsl('+n%25360+',90%25,50%25)';x.fillRect(0,0,1900,1000);x.fillStyle='white';x.fillRect(n*9%251900,0,60,1000);x.font='200px sans-serif';x.fillText(Date.now()%25100000,500,600);requestAnimationFrame(f)})()</script>`;
  const anim = await _electron.launch({ executablePath: path.join(__dirname, '../node_modules/electron/dist/electron'), args: ['--no-sandbox', path.join(__dirname, 'tv.js')], env: { ...process.env, TV_URL: page } }); await anim.firstWindow();
  // Ticket wie "Dieser PC" holen
  const start = (opts) => app.evaluate(async (_, [p, o]) => { const r = process.getBuiltinModule('module').createRequire(`${process.cwd()}/src/x.js`)('./link'); const q = await r.openLocal(p); q.f.writeJSON({ op: 'start', count: 1, monitor: '', opts: o }); const j = await q.f.json(); q.sock.destroy(); return j.tickets[0]; }, [+port, opts]);
  const quelle = () => app.evaluate(() => process.getBuiltinModule('module').createRequire(`${process.cwd()}/src/x.js`)('./castsource').ensure()); await quelle();
  const tvApp = await _electron.launch({ executablePath: path.join(__dirname, '../node_modules/electron/dist/electron'), args: ['--no-sandbox', path.join(__dirname, 'tv.js')], env: { ...process.env, DISPLAY: process.env.TVDISPLAY, TV_AUTOPLAY: process.env.TV_AUTOPLAY || 'no-user-gesture-required', TV_URL: `http://127.0.0.1:${port}/cast/${await start({ audio: 1, fps: 30, height: 1080, kbit: 8000 })}` } });
  const tv = await tvApp.firstWindow(); tv.on('console', (m) => console.log('[tv]', m.text())); tv.on('pageerror', (e) => console.log('[tv]', e.message));
  const V = () => tv.evaluate(() => { const v = document.querySelector('video'); if (!v || !v.videoWidth) return null; const q = v.getVideoPlaybackQuality(); const b = v.buffered; return { w: v.videoWidth, h: v.videoHeight, t: v.currentTime, frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, lag: b.length ? +(b.end(b.length - 1) - v.currentTime).toFixed(3) : -1, ranges: b.length, muted: v.muted, audio: v.webkitAudioDecodedByteCount, paused: v.paused, text: document.getElementById('t').textContent }; });
  await until(() => /Fernseher zeigt Video/.test(log), 'Rückmeldung', 20000); // vorher kein evaluate: das zählt als Antippen
  await until(async () => { const x = await V(); return x && x.t > 0 && !x.paused; }, 'Video läuft', 20000).catch((e) => { console.log(log); throw e; });
  await tv.waitForTimeout(3000); const a = await V(); await tv.waitForTimeout(6000); const b = await V(); const fps = (b.frames - a.frames - (b.dropped - a.dropped)) / 6;
  console.log('Video', JSON.stringify(b), `${fps.toFixed(1)} Bilder/s, Lauf ${(b.t - a.t).toFixed(2)} s in 6 s`); await tv.screenshot({ path: path.join(out, 'video.png') });
  assert(Math.abs(b.t - a.t - 6) < 0.5, 'läuft in Echtzeit'); assert(b.lag < 1, 'Puffer klein'); assert.equal(b.text, ''); if (b.audio !== undefined) assert(b.audio > a.audio, 'Ton kommt an'); if (process.env.TV_AUTOPLAY) assert(b.muted); else assert(!b.muted); console.log('ok Video und Ton');
  const conf = /Fernseher zeigt Video: (.*)/.exec(log); assert(conf, log); console.log('ok Rückmeldung', conf[1]);
  // Sperren -> Einzelbilder, Entsperren -> Video
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen')); await until(() => tv.evaluate(() => !!document.querySelector('canvas')), 'Einzelbilder bei Sperre', 10000); await app.evaluate(({ powerMonitor }) => powerMonitor.emit('unlock-screen')); await until(async () => { const x = await V(); return x && x.t > 0; }, 'wieder Video', 15000); console.log('ok Sperren und Entsperren');
  await home.close(); await tv.waitForTimeout(1500); assert((await V()).t > 0); console.log('ok läuft bei geschlossenem Hauptfenster weiter');
  const n = log.length; await tvApp.close(); await until(() => /Videoquelle getrennt/.test(log.slice(n)), 'App beendet sich', 10000); console.log('ok App beendet sich danach selbst'); process.exit();
})().catch((e) => { console.error('FEHLER', e.message.slice(0, 700)); process.exit(1); });
