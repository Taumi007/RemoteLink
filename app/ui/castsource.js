// Unsichtbares Fenster: nimmt einen Monitor samt PC-Ton auf und kodiert ihn als H.264 und Opus.
import { videoInit, audioInit, fragment } from './mp4.js'; import { Pcm } from './pcm.js'; import { Mp3Encoder } from './lame.js';
const { on, send, ready } = window.capture; const CONFIG = 1; const VIDEO = 2; const AUDIO = 3; const FAILED = 4; const INFO = 7; const MP3 = 8;
const text = (o) => new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o)); const b64 = (u) => { let s = ''; for (const c of u) s += String.fromCharCode(c); return btoa(s); };
let over = false; const fail = (e) => { if (over) return; over = true; send(FAILED, 0, text(e && e.message ? `${e.name}: ${e.message}` : String(e))); };
window.addEventListener('error', (e) => fail(e.error || e.message)); window.addEventListener('unhandledrejection', (e) => fail(e.reason));

async function pick(width, height, fps, bitrate, soft) {
  const big = width * height > 1920 * 1088 || fps > 30; const lv = width * height > 1920 * 1088 ? '33' : big ? '2a' : '28';
  // Der Fernseher soll in Hardware dekodieren: H.264, wenn möglich auch in Hardware kodiert
  for (const hw of soft ? ['prefer-software', 'no-preference'] : ['prefer-hardware', 'no-preference']) for (const p of ['6400', '4d00', '42e0', '4200']) {
    const c = { codec: `avc1.${p}${lv}`, width, height, framerate: fps, bitrate, bitrateMode: 'variable', latencyMode: 'realtime', hardwareAcceleration: hw, avc: { format: 'avc' } };
    if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) return c;
  }
  throw new Error('Dieser PC kann kein H.264 kodieren.');
}

async function main({ fps, height: maxH, kbit, audio, speaker, wav, tone }) {
  audio = audio || speaker ? 1 : 0;
  const maxW = Math.round(maxH * 16 / 9); const video = { width: { max: maxW }, height: { max: maxH }, frameRate: { max: fps } }; let media;
  const get = (a) => navigator.mediaDevices.getDisplayMedia({ video, audio: a ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false });
  try { media = await get(audio && !tone); } catch (e) { if (!audio || tone) throw e; console.log('ohne Ton:', e.message); media = await get(false); }
  if (tone) { const c = new AudioContext(); const o = c.createOscillator(); const d = c.createMediaStreamDestination(); o.connect(d); o.start(); media.addTrack(d.stream.getAudioTracks()[0]); }
  const vt = media.getVideoTracks()[0]; const at = audio ? media.getAudioTracks()[0] : null; vt.onended = () => fail('Aufnahme beendet'); vt.contentHint = 'motion';

  let frame = null; let grabbed = 0; let made = 0; let skipped = 0; let slow = 0; let soft = false; const vr = new MediaStreamTrackProcessor({ track: vt, maxBufferSize: 1 }).readable.getReader();
  (async () => { for (;;) { const { value, done } = await vr.read(); if (done) { fail('Aufnahme beendet'); return; } grabbed++; if (frame) frame.close(); frame = value; } })().catch(fail);
  const until = performance.now() + 7000; while (!frame) { if (performance.now() > until) throw new Error('Es kommt kein Bild.'); await new Promise((r) => setTimeout(r, 20)); }

  const t0 = performance.now(); const step = 90000 / fps; let rate = kbit * 1000; let cfg = null; let enc = null; let size = ''; let wantKey = true; let lastKey = 0; let index = -1; let conf = null; let switching = false; let raised = t0;
  let audioCodec = ''; const publish = (avcC) => { conf = { width: cfg.width, height: cfg.height, codec: cfg.codec, hw: cfg.hardwareAcceleration, video: b64(videoInit(cfg.width, cfg.height, avcC)), ...(audioCodec ? { audioCodec, audio: b64(audioInit()) } : {}) }; send(CONFIG, 0, text(conf)); };
  async function setup(w, h) {
    switching = true; const c = await pick(w, h, fps, rate, soft); if (enc && enc.state !== 'closed') enc.close(); cfg = c;
    enc = new VideoEncoder({ error: fail, output: (chunk, meta) => { made++;
      if (meta?.decoderConfig?.description) { const d = meta.decoderConfig.description; const n = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d); const k = b64(n); if (k !== setup.last) { setup.last = k; publish(n.slice()); } }
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); send(VIDEO, chunk.type === 'key' ? 1 : 0, fragment(Math.round(chunk.timestamp * 0.09), Math.round(step), chunk.type === 'key', data));
    } }); setup.last = ''; enc.configure(cfg); size = `${w}x${h}`; wantKey = true; switching = false;
  }
  // Schrittweise verkleinern, wenn Fernseher oder PC nicht mitkommen
  function smaller() {
    const h = [1080, 720, 540].find((x) => x < Math.min(maxH, frame.displayHeight)); if (!h) return; maxH = h;
    vt.applyConstraints({ width: { max: Math.round(h * 16 / 9) }, height: { max: h }, frameRate: { max: fps } }).catch((e) => console.log('Verkleinern:', e.message));
  }
  setInterval(() => {
    send(INFO, 0, text({ fps: made, grabbed, skipped, hw: cfg?.hardwareAcceleration === 'prefer-hardware', codec: cfg?.codec, w: cfg?.width, h: cfg?.height, kbit: Math.round(rate / 1000) }));
    if (performance.now() - t0 > 4000 && made < fps * 0.7) slow++; else slow = Math.max(0, slow - 1); made = 0; grabbed = 0; skipped = 0;
    if (slow >= 4) { slow = 0; if (!soft && cfg?.hardwareAcceleration === 'prefer-hardware') { soft = true; size = ''; } else smaller(); }
  }, 1000);
  on((cmd) => {
    if (cmd === 'smaller') smaller();
    if (cmd === 'key') wantKey = true;
    if (cmd === 'slower' && enc) { rate = Math.max(1000000, rate * 0.7); raised = performance.now(); cfg = { ...cfg, bitrate: rate }; enc.configure(cfg); wantKey = true; }
  });

  if (at) {
    const c = { codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 }; const pcm = new Pcm(); const N = 960; let sent = 0; if (!speaker) audioCodec = 'opus'; let n = 0; const mp3 = speaker && !wav ? new Mp3Encoder(2, 48000, 192) : null; let il = new Int16Array(0); let ir = il;
    const s16 = (a) => Int16Array.from(a, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767)))); const cat = (a, b) => { const o = new Int16Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
    const toMp3 = (d) => { il = cat(il, s16(d.subarray(0, N))); ir = cat(ir, s16(d.subarray(N))); while (il.length >= 1152) { const o = mp3.encodeBuffer(il.subarray(0, 1152), ir.subarray(0, 1152)); il = il.slice(1152); ir = ir.slice(1152); if (o.length) send(MP3, 0, new Uint8Array(o)); } };
    const ae = new AudioEncoder({ error: fail, output: (chunk) => { const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); send(AUDIO, 1, fragment(n++ * N, N, true, d)); } }); ae.configure(c);
    // AudioContext bringt jede Abtastrate auf 48 kHz
    const ctx = new AudioContext({ sampleRate: 48000 }); const dst = ctx.createMediaStreamDestination(); dst.channelCount = 2; ctx.createMediaStreamSource(new MediaStream([at])).connect(dst); await ctx.resume();
    const ar = new MediaStreamTrackProcessor({ track: dst.stream.getAudioTracks()[0] }).readable.getReader();
    (async () => { for (;;) { const { value: a, done } = await ar.read(); if (done) return; const l = new Float32Array(a.numberOfFrames); const r = new Float32Array(a.numberOfFrames); a.copyTo(l, { planeIndex: 0, format: 'f32-planar' }); if (a.numberOfChannels > 1) a.copyTo(r, { planeIndex: 1, format: 'f32-planar' }); else r.set(l); a.close(); pcm.push(l, r); } })().catch((e) => console.log('Ton:', e.message));
    setInterval(() => { const due = Math.floor((performance.now() - t0) * 48 / N); for (; sent < due && !over; sent++) { if (speaker && wav) { const d = pcm.take(N); const o = new Int16Array(N * 2); for (let i = 0; i < N; i++) for (let k = 0; k < 2; k++) o[i * 2 + k] = Math.max(-32768, Math.min(32767, Math.round(d[k * N + i] * 32767))); send(MP3, 0, new Uint8Array(o.buffer)); continue; } if (mp3) { toMp3(pcm.take(N)); continue; } const a = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: N, numberOfChannels: 2, timestamp: Math.round(sent * N / 0.048), data: pcm.take(N) }); ae.encode(a); a.close(); } }, 10);
  }

  // Feste Bildrate: Auch bei stehendem Bild geht laufend etwas hinaus, sonst bliebe der Fernseher stehen
  const tick = () => {
    if (over) return; const now = performance.now(); const i = Math.floor((now - t0) * fps / 1000); setTimeout(tick, Math.max(1, t0 + (i + 1) * 1000 / fps - performance.now()));
    if (i <= index || switching || !frame) return; const w = frame.displayWidth & ~1; const h = frame.displayHeight & ~1;
    if (size !== `${w}x${h}`) { setup(w, h).catch(fail); return; }
    if (enc.encodeQueueSize > 2) { skipped++; return; } index = i; // Encoder kommt nicht nach: Bild auslassen
    if (rate < kbit * 1000 && now - raised > 20000) { raised = now; rate = Math.min(kbit * 1000, rate * 1.15); cfg = { ...cfg, bitrate: rate }; enc.configure(cfg); }
    const key = wantKey || now - lastKey > 5000; if (key) { wantKey = false; lastKey = now; }
    const f = new VideoFrame(frame, { timestamp: Math.round(i * 1e6 / fps), visibleRect: { x: frame.visibleRect.x, y: frame.visibleRect.y, width: frame.visibleRect.width & ~1, height: frame.visibleRect.height & ~1 }, displayWidth: w, displayHeight: h }); enc.encode(f, { keyFrame: key }); f.close();
  };
  tick();
}
ready().then(main).catch(fail);
