// Bündelt die Fernseher-Seite nach server/cast/cast.js (nach Änderungen an cast.mjs oder noVNC ausführen).
// noVNC steht unter MPL 2.0; der Lizenzhinweis bleibt im Ergebnis erhalten.
const esbuild = require('esbuild'); const fs = require('fs'); const path = require('path'); const dir = path.join(__dirname, '..', '..', 'server', 'cast');
// Wird hier nicht gebraucht und verlangt sonst einen sehr neuen Browser (Top-Level-Await)
const noH264 = { name: 'no-h264', setup(b) { b.onLoad({ filter: /util[\\/]browser\.js$/ }, (a) => { const s = fs.readFileSync(a.path, 'utf8'); const r = s.replace(/supportsWebCodecsH264Decode = await [^;]+;/, 'supportsWebCodecsH264Decode = false;'); if (r === s) throw new Error('noVNC hat sich geändert'); return { contents: r }; }); } };
esbuild.build({ entryPoints: [path.join(dir, 'cast.mjs')], outfile: path.join(dir, 'cast.js'), bundle: true, minify: true, format: 'iife', target: 'chrome64', charset: 'utf8', legalComments: 'eof', plugins: [noH264], banner: { js: '/* enthält noVNC (https://github.com/novnc/noVNC), Mozilla Public License 2.0 */' } }).catch(() => process.exit(1));
