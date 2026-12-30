// Spielt H.264 und Opus mit möglichst wenig Verzögerung über Media Source Extensions ab.
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const MS = window.MediaSource; const can = (t) => { try { return !!MS && MS.isTypeSupported(t); } catch { return false; } };
export const support = { video: can('video/mp4; codecs="avc1.640028"'), audio: can('audio/mp4; codecs="opus"') };

// Safari ist beim Ton empfindlicher: dort mehr Vorrat, Ton in Stücken zu 100 ms und später nachregeln
const APPLE = /Apple/.test(navigator.vendor || '');

export function player(parent, { playing, report, failed }) {
  const v = document.createElement('video'); v.style.cssText = 'position:absolute;inset:0;top:0;left:0;width:100%;height:100%;object-fit:contain;background:#000'; v.playsInline = true; v.disableRemotePlayback = true; parent.appendChild(v);
  let ms = null; let tracks = []; let gen = 0; let started = false; let dead = false; let least = 0.15; let target = least; let chasing = false; let stalls = 0; let calm = 0; let blocked = false; let lastFrames = 0; let lastTime = -1; let hangs = 0;
  const pump = (t) => {
    if (dead || !t.sb || t.sb.updating || ms.readyState !== 'open') return;
    try {
      const b = t.sb.buffered; if (b.length && v.currentTime - b.start(0) > 12) { t.sb.remove(0, v.currentTime - 6); return; }
      if (!t.q.length || APPLE && t.audio && t.q.length < 5) return; const n = t.q.reduce((a, x) => a + x.length, 0); const o = new Uint8Array(n); let p = 0; for (const x of t.q) { o.set(x, p); p += x.length; } t.q = []; t.sb.appendBuffer(o);
    } catch (e) { stop(); failed(e); }
  };
  function config(c) {
    const g = ++gen; if (ms) URL.revokeObjectURL(v.src); started = false; ms = new MS(); const m = ms;
    tracks = [{ type: `video/mp4; codecs="${c.codec}"`, q: [bytes(c.video)] }]; if (c.audio && support.audio) tracks.push({ audio: true, type: 'audio/mp4; codecs="opus"', q: [bytes(c.audio)] });
    least = APPLE && tracks.length > 1 ? 0.4 : 0.15; target = Math.max(target, least); chasing = false;
    const list = tracks; m.addEventListener('sourceopen', () => { if (g !== gen) return; try { for (const t of list) { t.sb = m.addSourceBuffer(t.type); t.sb.addEventListener('updateend', () => { if (g === gen) { pump(t); follow(); } }); } list.forEach(pump); } catch (e) { stop(); failed(e); } }, { once: true });
    v.src = URL.createObjectURL(m);
  }
  function play() {
    v.play().catch((e) => { if (e.name !== 'NotAllowedError' || v.muted) return; blocked = true; v.muted = true; v.play().catch(() => {}); }); // Ton ohne Antippen gesperrt: wenigstens das Bild
  }
  // Knapp hinter dem neuesten Bild bleiben
  function follow() {
    const b = v.buffered; if (!b.length) return; const end = b.end(b.length - 1); const start = b.start(b.length - 1);
    if (!started) { if (end - start < target) return; started = true; v.currentTime = Math.max(start, end - target); play(); return; }
    const lag = end - v.currentTime; if (v.currentTime < start || lag > least + 1.05) { v.currentTime = Math.max(start, end - target); return; }
    // Einmal angefangen, wird bis zum Ziel aufgeholt: Jeder Wechsel des Tempos kann im Ton klicken
    chasing = lag > target + (chasing ? 0.03 : APPLE ? 0.4 : 0.25); const r = chasing ? 1.05 : 1; if (v.playbackRate !== r) v.playbackRate = r;
  }
  v.addEventListener('playing', () => playing()); v.addEventListener('waiting', () => { if (started) { stalls++; calm = 0; target = Math.min(0.8, target + 0.05); } });
  v.addEventListener('error', () => { if (!dead) { stop(); failed(v.error); } });
  const timer = setInterval(() => {
    const q = v.getVideoPlaybackQuality(); const b = v.buffered; if (++calm > 30 && target > least + 0.01) { target -= 0.05; calm = 0; }
    if (started && v.currentTime === lastTime) { if (++hangs > 2) { hangs = 0; follow(); if (v.paused) play(); } } else hangs = 0; lastTime = v.currentTime;
    report({ w: v.videoWidth, h: v.videoHeight, fps: q.totalVideoFrames - q.droppedVideoFrames - lastFrames, dropped: q.droppedVideoFrames, delay: b.length ? Math.round((b.end(b.length - 1) - v.currentTime) * 1000) : 0, muted: blocked, stalls }); lastFrames = q.totalVideoFrames - q.droppedVideoFrames;
  }, 1000);
  function stop() { if (dead) return; dead = true; clearInterval(timer); gen++; v.removeAttribute('src'); v.load(); v.remove(); }
  return { stop, data(d) { if (dead) return; const u = new Uint8Array(d); const p = u.subarray(2); if (u[0] === 1) config(JSON.parse(new TextDecoder().decode(p))); else { const t = tracks[u[0] === 2 ? 0 : 1]; if (t) { t.q.push(p); pump(t); } } } };
}
