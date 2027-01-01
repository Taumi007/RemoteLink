// Webcam im Gespräch. Je Paket: 1 = Schlüsselbild, 0 = Folgebild, 2 = Kamera aus; dann laufende Nummer, dann VP8.
export class Cam {
  constructor({ send, show, note }) { Object.assign(this, { send, show, note }); this.seq = 0; this.want = -1; this.stats = { in: 0, out: 0 }; this.cv = document.createElement('canvas'); this.cx = this.cv.getContext('2d'); this.mine = null; }
  async start() {
    const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } } }).catch((e) => { throw new Error(e.name === 'NotFoundError' ? 'Hier ist keine Webcam angeschlossen.' : e.name === 'NotReadableError' ? 'Die Webcam wird gerade von einem anderen Programm benutzt.' : 'Die Webcam ist nicht freigegeben. Erlaube sie RemoteLink in den Einstellungen dieses Geräts unter „Datenschutz“.'); });
    if (this.dead) { s.getTracks().forEach((t) => t.stop()); return; } this.stream = s; const v = document.createElement('video'); v.muted = true; v.srcObject = s; v.play().catch(() => {}); this.mine = v; const t = s.getVideoTracks()[0]; t.onended = () => this.stop(); this.show();
    const reader = new MediaStreamTrackProcessor({ track: t, maxBufferSize: 1 }).readable.getReader(); let key = 0; let w = 0; let h = 0;
    const enc = new VideoEncoder({ error: (e) => { this.note(`Webcam: ${e.message}`); this.stop(); }, output: (c) => { if (this.stream !== s) return; const d = new Uint8Array(3 + c.byteLength); d[0] = c.type === 'key' ? 1 : 0; d[1] = this.seq >> 8 & 255; d[2] = this.seq++ & 255; c.copyTo(d.subarray(3)); this.stats.out++; this.send(d); } });
    (async () => { for (;;) { const { value: f, done } = await reader.read(); if (done || this.stream !== s) { if (f) f.close(); break; } if (f.displayWidth !== w || f.displayHeight !== h) { w = f.displayWidth; h = f.displayHeight; const k = Math.min(1, 540 / h); enc.configure({ codec: 'vp8', width: Math.round(w * k) & ~1, height: Math.round(h * k) & ~1, bitrate: 1500000, framerate: 30, latencyMode: 'realtime' }); key = 0; } if (enc.encodeQueueSize < 3) { const now = performance.now(); const k = now - key > 2000; if (k) key = now; enc.encode(f, { keyFrame: k }); } f.close(); } if (enc.state !== 'closed') enc.close(); })().catch(() => {});
  }
  stop() { if (!this.stream) return; this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; this.mine = null; this.send(new Uint8Array([2, 0, 0])); this.show(); }
  push(d) {
    if (this.dead || d.length < 3) return; if (d[0] === 2) { this.away(); return; } const n = d[1] << 8 | d[2]; if (d[0] !== 1 && n !== this.want) { this.want = -1; return; } this.want = (n + 1) & 65535; this.live = true; this.stats.in++;
    if (!this.dec || this.dec.state === 'closed') { if (d[0] !== 1) return; this.dec = new VideoDecoder({ error: () => { this.want = -1; }, output: (f) => { if (!this.dead && this.live) { if (this.cv.width !== f.displayWidth) { this.cv.width = f.displayWidth; this.cv.height = f.displayHeight; } this.cx.drawImage(f, 0, 0); if (!this.seen) { this.seen = true; this.show(); } } f.close(); } }); this.dec.configure({ codec: 'vp8', optimizeForLatency: true }); }
    this.dec.decode(new EncodedVideoChunk({ type: d[0] === 1 ? 'key' : 'delta', timestamp: this.stats.in * 33333, data: d.slice(3) }));
  }
  away() { this.want = -1; this.live = false; // verspätete Bilder zählen nicht mehr
    if (this.seen) { this.seen = false; this.show(); } }
  end() { if (this.dead) return; this.stop(); this.dead = true; if (this.dec && this.dec.state !== 'closed') this.dec.close(); this.seen = false; this.show(); }
}
