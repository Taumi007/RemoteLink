// Spielt den Ton des anderen Geräts mit kurzem Puffer ab.
export class Sound {
  constructor({ open, close, note, end }) { this.o = { close, note, end }; this.id = `t${crypto.randomUUID()}`; this.dead = false; this.ctx = null; this.node = null; this.s = { bytes: 0, rate: 0, fill: 0, peak: 0, gaps: 0 }; this.q = Promise.resolve(); queueMicrotask(() => { if (!this.dead) open(this.id); }); }
  stats() { return { ...this.s, state: this.ctx && this.ctx.state }; }
  event(ev, d) {
    if (this.dead) return; if (ev === 'fail') { this.o.note(`Ton: ${d.message}`); this.over('fail'); return; } if (ev === 'taken') { this.over('taken'); return; } if (ev === 'close') { this.over('lost'); return; } if (ev !== 'data' || !d.length) return;
    if (d[0] === 0) { const m = JSON.parse(new TextDecoder().decode(d.subarray(1))); if (m.error) this.o.note(m.error); else this.q = this.q.then(() => this.setup(m)).catch((e) => { this.o.note(`Ton: ${e.message}`); this.over('fail'); }); return; }
    this.s.bytes += d.length; const b = d.slice(1); this.q = this.q.then(() => { if (this.node) this.node.port.postMessage(b, [b.buffer]); });
  }
  async setup({ rate, ch }) {
    if (this.dead) return; if (this.ctx) await this.ctx.close(); this.node = null; const c = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }); this.ctx = c; this.s.rate = rate;
    await c.audioWorklet.addModule('sound-worklet.js'); if (this.dead) return; const n = new AudioWorkletNode(c, 'fernton', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { ch } }); n.port.onmessage = (e) => Object.assign(this.s, e.data); this.gain = c.createGain(); n.connect(this.gain); this.gain.connect(c.destination); await c.resume(); this.node = n;
  }
  // Wer gerade spricht, hört die eigene Stimme sonst aus den Lautsprechern dort zurück
  duck(on) { if (this.gain && this.ducked !== on) { this.ducked = on; this.gain.gain.setTargetAtTime(on ? 0.06 : 1, this.ctx.currentTime, 0.03); } }
  over(why) { this.stop(); this.o.end(why); }
  stop() { if (this.dead) return; this.dead = true; if (this.ctx) this.ctx.close().catch(() => {}); this.o.close(this.id); }
}
