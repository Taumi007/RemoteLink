// Unsichtbares Fenster: nimmt Bildschirm, PC-Ton, Mikrofon und Webcam getrennt auf. Alle Spuren beginnen
// beim gleichen Zeitpunkt und laufen nach der Uhr, damit mehrere Geräte zusammenpassen.
import { Pcm } from './pcm.js'; import { pickCodec } from './reccodec.js';
const { on, send, ready } = window.capture; const json = (o) => new TextEncoder().encode(JSON.stringify(o)); const say = (o) => send('info', 0, json(o)); const fail = (e) => say({ error: e && e.message ? e.message : String(e) });
window.addEventListener('error', (e) => fail(e.error || e.message)); window.addEventListener('unhandledrejection', (e) => fail(e.reason));
const LAG = 100; const N = 960; let begin = 0; let ended = false; const ends = []; const starts = []; const clock = () => performance.timeOrigin + performance.now() - begin;

// --- Bild: feste Bildrate, Auflösung bleibt für die ganze Datei gleich ---
async function video(track, name, { fps, maxH }) {
  let frame = null; const vr = new MediaStreamTrackProcessor({ track, maxBufferSize: 2 }).readable.getReader(); (async () => { for (;;) { const { value, done } = await vr.read(); if (done) return; if (frame) frame.close(); frame = value; } })().catch(() => {});
  const wait = performance.now() + 8000; while (!frame) { if (performance.now() > wait) throw new Error(`${name}: Es kommt kein Bild.`); await new Promise((r) => setTimeout(r, 20)); }
  const k = Math.min(1, maxH / frame.displayHeight); const w = Math.round(frame.displayWidth * k) & ~1; const h = Math.round(frame.displayHeight * k) & ~1; const cfg = await pickCodec(w, h, fps, Math.min(130e6, Math.max(6e6, w * h * fps * 0.4))); if (!cfg) throw new Error('Dieses Gerät kann kein Video kodieren.');
  let id = -1; let skipped = 0; let last = -1; let cv = null; const meta = []; const keys = new Map();
  const enc = new VideoEncoder({ error: fail, output: (c, m) => {
    if (id < 0) { const d = m?.decoderConfig?.description; if (!d) { fail('Encoder liefert keine Beschreibung'); return; } const u = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d); let s = ''; for (const x of u) s += String.fromCharCode(x); id = nextId++; send('track', id, json({ file: name === 'Webcam' ? 'cam' : 'main', kind: 'video', name, fourcc: cfg.codec.startsWith('avc') ? 'avc1' : 'hvc1', w, h, fps, desc: btoa(s) })); }
    const b = new Uint8Array(c.byteLength); c.copyTo(b); send('video', id, b, Math.round(c.timestamp * fps / 1e6), c.type === 'key');
  } }); enc.configure(cfg);
  const shape = (ts) => {
    if (frame.displayWidth === w && frame.displayHeight === h) return new VideoFrame(frame, { timestamp: ts });
    if (!cv) { cv = new OffscreenCanvas(w, h); cv.cx = cv.getContext('2d', { alpha: false }); } const q = Math.min(w / frame.displayWidth, h / frame.displayHeight); const a = frame.displayWidth * q; const b = frame.displayHeight * q; cv.cx.fillRect(0, 0, w, h); cv.cx.drawImage(frame, (w - a) / 2, (h - b) / 2, a, b); return new VideoFrame(cv, { timestamp: ts });
  };
  const tick = () => {
    if (ended) return; const t = clock(); const i = Math.floor(t * fps / 1000); setTimeout(tick, Math.max(1, (i + 1) * 1000 / fps - clock())); if (i <= last) return; if (enc.encodeQueueSize > 8) { skipped++; return; }
    if (last >= 0) skipped += i - last - 1; const n = last < 0 ? 0 : i; last = i; const f = shape(Math.round(n * 1e6 / fps)); enc.encode(f, { keyFrame: n === 0 || Math.floor(n / fps) !== keys.get('s') }); keys.set('s', Math.floor(n / fps)); f.close();
  };
  starts.push(() => tick()); ends.push(async () => { await enc.flush().catch(() => {}); return { skipped }; }); meta.push(cfg); say({ video: { name, w, h, fps, codec: cfg.codec, hw: cfg.hardwareAcceleration === 'prefer-hardware' } });
}
let nextId = 0;

// --- Ton: unkomprimiert, Pausen werden zu Stille ---
// stream fehlt: Die Abtastwerte kommen fertig vom Server-Programm der App (16 Bit, stereo)
let fed = null;
async function audio(stream, name, ch) {
  const ctx = stream && new AudioContext({ sampleRate: 48000 }); let ar = null; if (ctx) { const dst = ctx.createMediaStreamDestination(); dst.channelCount = ch; ctx.createMediaStreamSource(stream).connect(dst); await ctx.resume(); ar = new MediaStreamTrackProcessor({ track: dst.stream.getAudioTracks()[0] }).readable.getReader(); } const pcm = new Pcm(48000, LAG / 1000, 0.4); let live = false; let sent = 0; let peak = 0;
  if (!ar) fed = (d) => { if (!live) return; const s = new Int16Array(d.slice().buffer); const k = s.length >> 1; const l = new Float32Array(k); const r = new Float32Array(k); for (let i = 0; i < k; i++) { l[i] = s[i * 2] / 32768; r[i] = s[i * 2 + 1] / 32768; } pcm.push(l, r); };
  else (async () => { for (;;) { const { value: a, done } = await ar.read(); if (done) return; const l = new Float32Array(a.numberOfFrames); a.copyTo(l, { planeIndex: 0, format: 'f32-planar' }); let r = l; if (a.numberOfChannels > 1) { r = new Float32Array(l.length); a.copyTo(r, { planeIndex: 1, format: 'f32-planar' }); } a.close(); if (live) pcm.push(l, r); } })().catch((e) => console.log('Ton:', e.message));
  const id = nextId++; send('track', id, json({ file: 'main', kind: 'audio', name, ch })); const put = () => { const d = pcm.take(N); const o = new Int16Array(N * ch); for (let i = 0; i < N; i++) for (let k = 0; k < ch; k++) { const v = d[k * N + i]; if (Math.abs(v) > peak) peak = Math.abs(v); o[i * ch + k] = Math.max(-32768, Math.min(32767, Math.round(v * 32767))); } send('audio', id, new Uint8Array(o.buffer)); sent++; };
  let iv; starts.push(() => { live = true; iv = setInterval(() => { const due = Math.floor((clock() - LAG) * 48 / N); while (sent < due) put(); }, 20); });
  ends.push(async () => { clearInterval(iv); await new Promise((r) => setTimeout(r, LAG)); const due = Math.floor(stopAt * 48 / N); while (sent < due) put(); await ctx?.close(); return { peak: { [name]: peak } }; });
}

const step = (s) => { console.log('Schritt:', s); say({ step: s }); }; const soon = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} antwortet nicht`)), ms))]);
let stopAt = 0; async function main(o) {
  const none = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }; const q = { fps: o.fps, maxH: o.height || 9999 };
  if (o.fed && !o.screen) await audio(null, 'PC-Ton', 2);
  else if (o.screen || o.sound) {
    const get = (a) => navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: o.fps } }, audio: a ? none : false }); let m;
    for (const a of o.sound && !o.tone && !o.fed ? [true, false] : [false]) { step(a ? 'Bildschirm und Ton' : 'Bildschirm'); try { m = await soon(get(a), a ? 8000 : 12000, a ? 'Der Ton' : 'Der Bildschirm'); break; } catch (e) { console.log('Aufnahme, Ton', a, e.name, e.message); if (!a) throw new Error('Der Bildschirm lässt sich nicht aufnehmen.'); } } const vt = m.getVideoTracks()[0]; vt.contentHint = 'motion'; vt.onended = () => say({ lost: true }); if (o.screen) step('Encoder'); if (o.screen) await video(vt, 'Bildschirm', q);
    let s = m.getAudioTracks().length ? new MediaStream(m.getAudioTracks()) : null; if (o.tone) { const c = new AudioContext(); const os = c.createOscillator(); const d = c.createMediaStreamDestination(); os.connect(d); os.start(); s = d.stream; }
    if (o.sound) { step('Ton'); if (o.fed) await audio(null, 'PC-Ton', 2); else if (s) await audio(s, 'PC-Ton', 2); else say({ note: 'Der Ton dieses Geräts lässt sich nicht aufnehmen, das Bild schon.' }); }
  }
  // Das Mikrofon möglichst unbearbeitet; nur das Echo der Lautsprecher wird entfernt
  if (o.mic) try { step('Mikrofon'); await audio(await soon(navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 } }), 6000, 'Das Mikrofon'), 'Mikrofon', 1); } catch (e) { console.log('Mikrofon:', e.message); say({ note: 'Kein Mikrofon verfügbar, es wird ohne aufgenommen.' }); }
  if (o.cam) try { step('Webcam'); const c = await soon(navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } }), 6000, 'Die Webcam'); await video(c.getVideoTracks()[0], 'Webcam', { fps: 30, maxH: 1080 }); } catch (e) { console.log('Webcam:', e.message); say({ note: 'Keine Webcam verfügbar, es wird ohne aufgenommen.' }); }
  if (!starts.length && !o.native) throw new Error('Auf diesem Gerät gibt es nichts aufzunehmen.'); say({ ready: true });
}
on(async (cmd) => {
  if (cmd.pcm) { fed?.(cmd.pcm); return; }
  if (cmd.at) { begin = cmd.at; const go = () => { const d = -clock(); if (d > 0) { setTimeout(go, d > 30 ? d - 20 : 1); return; } starts.forEach((f) => f()); say({ began: true }); }; go(); }
  if (cmd.stop && !ended) { stopAt = clock(); ended = true; const r = await Promise.all(ends.map((f) => f())); say({ done: true, skipped: r.reduce((a, x) => a + (x.skipped || 0), 0), peak: Object.assign({}, ...r.map((x) => x.peak || {})) }); }
});
ready().then(main).catch(fail);
