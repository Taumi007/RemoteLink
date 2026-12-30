// Google Cast gegen Googles eigenen Empfängercode (openscreen, siehe test/cast/README.md):
// node test/gcast.js <castrecv> <Aufnahme von e2e-video.js RECORD=…> <Ordner> [Verlust in %]
const assert = require('assert'); const { spawnSync } = require('child_process');
const { CastSession } = require('../src/gcast'); const { Viewer } = require('../src/viewer'); const { replay } = require('./replay'); const { castTv } = require('./cast/tv');
const [,, recv, rec, out, lossArg = '0'] = process.argv; const loss = Number(lossArg) / 100; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let keys = 0; const t = await castTv(recv, out, loss);
  const web = await replay(rec, { startOnKey: true, onKey: () => { keys++; } }); const viewer = new Viewer(`http://127.0.0.1:${web.port}/cast/x`); let ended = null;
  const s = new CastSession({ host: '127.0.0.1', port: t.port, viewer }); s.on('end', (t) => { ended = t; }); await s.open().catch((e) => { console.error(t.errs); throw e; }); console.log('ok Verhandlung mit Googles Empfänger');
  await wait(3500); const a = await t.stat(); await wait(5000); const [v, au] = await t.stat(); const [v0, a0] = a; assert(v && au, `keine Werte: ${t.errs}`);
  const fps = (v.bilder - v0.bilder) / 5.2; const ap = (au.bilder - a0.bilder) / 5.2; console.log(JSON.stringify({ fps: +fps.toFixed(1), tonpakete: +ap.toFixed(1), video: v, ton: au, verworfen: t.dropped, durch: t.passed, wiederholt: s.video.resent + s.audio.resent, tv: web.last }));
  assert(fps > (loss ? 26 : 28.5) && fps < 32); assert(ap > 47 && ap < 53); assert(v.vorlauf[0] > (loss ? -200 : 100), 'Bilder kommen zu spät'); if (!loss) assert.equal(v.fehlend, 0);
  t.key(); const k0 = keys; await wait(700); assert(keys > k0, 'Schlüsselbild nicht angefordert'); console.log('ok Schlüsselbild auf Wunsch');
  s.close(); await wait(700); assert(!t.running, 'App läuft weiter'); assert.equal(ended, ''); console.log('ok beendet'); t.kill();
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'json', `${out}/video.h264`], { encoding: 'utf8' }); const st = JSON.parse(r.stdout).streams[0]; console.log(JSON.stringify(st), r.stderr.slice(0, 300)); assert(st.width === 1920 && st.nb_read_frames >= v.bilder - 2); if (!loss) assert.equal(r.stderr, ''); console.log('ok entschlüsseltes Bild abspielbar'); if (t.errs.replace(/NEGOTIATED|ENDE|\s/g, '')) console.log('Empfänger:', t.errs.slice(0, 600)); process.exit(0);
})().catch((e) => { console.error('FEHLER', e.message); process.exit(1); });
