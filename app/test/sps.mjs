// H.264-Kopf: Vermerk „Bilder kommen der Reihe nach“ einsetzen, ohne das Video zu verändern (braucht ffmpeg, sonst nur die festen Beispiele)
import assert from 'node:assert'; import { execFileSync } from 'node:child_process'; import { inOrder } from '../ui/sps.js';
const hex = (s) => Uint8Array.from(s.replace(/\s/g, '').match(/../g), (x) => parseInt(x, 16)); const join = (...a) => Uint8Array.from(a.flatMap((x) => [...x]));
// 1920×1080 High, mit Farbangaben, aber ohne Vermerk / ganz ohne Zusatzangaben
const plain = hex('00000001 67 64 00 28 ac d9 40 78 02 27 e5 40'); const rest = hex('00000001 68 eb e3 cb 22 c0 00000001 65 88 84');
const a = inOrder(join(plain, rest)); assert(a.length > plain.length + rest.length); assert.deepEqual([...a.slice(-rest.length)], [...rest]); assert.deepEqual([...inOrder(a)], [...a], 'ein zweites Mal ändert nichts'); assert.deepEqual([...inOrder(rest)], [...rest]); assert.deepEqual([...inOrder(hex('00000001 67 64'))], [...hex('00000001 67 64')]);
let ff = true; try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { ff = false; }
if (ff) for (const o of ['bframes=2:ref=3', 'bframes=0:ref=1:nal-hrd=cbr:vbv-maxrate=2000:vbv-bufsize=1000:bitrate=2000', 'bframes=2:ref=4:colorprim=bt709:sar=255/3']) {
  const run = (args, input) => execFileSync('ffmpeg', ['-v', 'error', ...args], { input, maxBuffer: 1e8 }); const v = run(['-f', 'lavfi', '-i', 'testsrc2=s=322x242:d=0.4', '-c:v', 'libx264', '-x264-params', o, '-f', 'h264', '-']);
  const n = Buffer.from(inOrder(new Uint8Array(v))); const md = (b) => run(['-f', 'h264', '-strict', '1', '-i', '-', '-f', 'rawvideo', '-'], b).length; assert.equal(md(n), md(v));
  const t = execFileSync('sh', ['-c', 'ffmpeg -v trace -f h264 -i - -c copy -bsf:v trace_headers -f null - 2>&1 | grep -m1 max_num_reorder_frames'], { input: n }).toString(); assert.match(t, /= 0/, t);
}
console.log(`ok H.264 der Reihe nach${ff ? '' : ' (ohne ffmpeg)'}`);
