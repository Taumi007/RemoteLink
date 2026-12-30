// Unsichtbares Fenster: Opus vom PC auspacken und als PCM mit 44,1 kHz zurückgeben (das verlangt AirPlay)
import { Resampler, LAG } from './resample.js';
let dec; let rs; let end = -1;
function fresh() {
  if (dec && dec.state !== 'closed') dec.close(); rs = new Resampler(); end = -1;
  dec = new AudioDecoder({ error: (e) => { console.log(`Ton: ${e.message}`); fresh(); }, output: (d) => {
    const t = d.timestamp / 1e6; if (end >= 0 && Math.abs(t - end) > 0.005) rs = new Resampler(); end = t + d.numberOfFrames / d.sampleRate; // nach einer Lücke neu ansetzen
    const c = [0, 1].map((k) => { const f = new Float32Array(d.numberOfFrames); d.copyTo(f, { planeIndex: Math.min(k, d.numberOfChannels - 1), format: 'f32-planar' }); return f; }); d.close(); const pcm = rs.push(...c); if (pcm.length) window.airsound.pcm(new Uint8Array(pcm.buffer), t - LAG);
  } });
  dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
}
fresh(); window.airsound.on((sec, data) => { if (dec.state === 'configured') dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(sec * 1e6), data })); }); window.airsound.ready();
