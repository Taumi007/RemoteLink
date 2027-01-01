// H.264, weil es jedes Schnittprogramm flüssig liest; nur was dafür zu groß ist, wird H.265. Möglichst mit der Grafikkarte.
export async function pickCodec(width, height, framerate, bitrate) {
  const px = width * height * framerate; const lv = px <= 1920 * 1088 * 30 ? '28' : px <= 1920 * 1088 * 60 ? '2a' : px <= 4096 * 2304 * 30 ? '33' : px <= 4096 * 2304 * 60 ? '34' : '3e'; const avc = ['6400', '4d00', '42e0'].map((p) => `avc1.${p}${lv}`); const hevc = ['hvc1.1.6.L186.B0', 'hvc1.1.6.L156.B0']; const big = width > 4096 || height > 4096;
  for (const hw of ['prefer-hardware', 'no-preference']) for (const codec of big ? hevc : [...avc, ...(hw === 'prefer-hardware' ? [] : hevc)]) {
    const c = { codec, width, height, framerate, bitrate, bitrateMode: 'variable', latencyMode: 'realtime', hardwareAcceleration: hw, ...(codec[0] === 'a' ? { avc: { format: 'avc' } } : { hevc: { format: 'hevc' } }) }; if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) return c;
  }
  return null;
}
