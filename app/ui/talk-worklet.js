// Mikrofon in Blöcke von 20 ms teilen
registerProcessor('mikrofon', class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(960); this.n = 0; }
  process(i) { const c = i[0][0]; if (c) for (let k = 0; k < c.length; k++) { this.b[this.n++] = c[k]; if (this.n === 960) { this.port.postMessage(this.b); this.n = 0; } } return true; }
});
