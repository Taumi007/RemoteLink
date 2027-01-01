// Gespräch: eigenes Mikrofon kodieren, die Gegenstelle abspielen. Je Paket ein Byte Lautstärke, dann Opus.
export class Talk {
  constructor({ send, note }) { this.send = send; this.note = note; this.muted = false; this.dead = false; this.loud = 0; this.stats = { out: 0, in: 0, peak: 0, mic: false }; this.seq = 0; }
  get speaking() { return performance.now() - this.loud < 600; }
  async start() {
    const c = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); this.ctx = c; await c.audioWorklet.addModule('sound-worklet.js'); await c.audioWorklet.addModule('talk-worklet.js'); if (this.dead) return;
    const n = new AudioWorkletNode(c, 'fernton', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { ch: 1 } }); n.port.onmessage = (e) => { this.stats.peak = Math.max(this.stats.peak, e.data.peak); }; n.connect(c.destination); this.node = n; this.decoder(); await c.resume();
    let s; try { s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); } catch (e) { if (!this.dead) this.note(e.name === 'NotFoundError' ? 'Hier ist kein Mikrofon angeschlossen. Du kannst nur zuhören.' : 'Das Mikrofon ist nicht freigegeben. Erlaube es RemoteLink in den Einstellungen dieses Geräts unter „Datenschutz“, dann neu anrufen. Bis dahin kannst du nur zuhören.'); return; }
    if (this.dead) { s.getTracks().forEach((t) => t.stop()); return; } this.stream = s; this.stats.mic = true;
    const enc = new AudioEncoder({ error: (e) => this.note(`Mikrofon: ${e.message}`), output: (k) => { if (this.dead) return; const d = new Uint8Array(1 + k.byteLength); d[0] = this.level; k.copyTo(d.subarray(1)); this.stats.out++; this.send(d); } });
    enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 40000, opus: { application: 'voip', frameDuration: 20000, useinbandfec: true, packetlossperc: 2 } }); this.enc = enc;
    const m = new AudioWorkletNode(c, 'mikrofon', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' }); c.createMediaStreamSource(s).connect(m);
    m.port.onmessage = (e) => { if (this.dead || this.muted || enc.state !== 'configured' || enc.encodeQueueSize > 10) return; let p = 0; for (const x of e.data) p = Math.max(p, Math.abs(x)); this.level = Math.min(255, Math.round(p * 255)); if (p > 0.03) this.loud = performance.now(); const a = new AudioData({ format: 'f32', sampleRate: 48000, numberOfFrames: 960, numberOfChannels: 1, timestamp: this.seq++ * 20000, data: e.data }); enc.encode(a); a.close(); };
  }
  decoder() {
    this.dec = new AudioDecoder({ error: () => { if (!this.dead) this.decoder(); }, output: (d) => { const f = new Float32Array(d.numberOfFrames); d.copyTo(f, { planeIndex: 0, format: 'f32-planar' }); d.close(); const b = new Int16Array(f.length); for (let i = 0; i < f.length; i++) b[i] = Math.max(-1, Math.min(1, f[i])) * 32767; if (this.node) this.node.port.postMessage(new Uint8Array(b.buffer), [b.buffer]); } });
    this.dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
  }
  push(d) { if (this.dead || !this.dec || d.length < 2 || this.dec.state !== 'configured') return; this.stats.in++; this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.stats.in * 20000, data: d.slice(1) })); }
  stop() { if (this.dead) return; this.dead = true; this.stream?.getTracks().forEach((t) => t.stop()); for (const x of [this.enc, this.dec]) if (x && x.state !== 'closed') x.close(); this.ctx?.close().catch(() => {}); }
}
