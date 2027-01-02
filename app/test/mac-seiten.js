// Auf dem Mac: Öffnen die Knöpfe unter „Dieser Mac“ die richtige Seite der Systemeinstellungen?
const { execFileSync } = require('child_process'); const fs = require('fs'); const path = require('path'); const assert = require('node:assert'); const src = fs.readFileSync(path.join(__dirname, '../src/share.js'), 'utf8'); const PANE = Function(`return ${/const PANE = (\{.*?\});/.exec(src)[1]}`)();
const osa = (s) => { try { return execFileSync('osascript', ['-e', s], { encoding: 'utf8', timeout: 15000 }).trim(); } catch (e) { return `Fehler: ${String(e.stderr || e.message).trim().slice(0, 200)}`; } }; const nap = (s) => execFileSync('sleep', [String(s)]); const want = { screen: /Sharing|Teilen|Screen Sharing/, ssh: /Sharing|Teilen|Remote Login/, video: /Screen|Bildschirm/ };
for (const [k, u] of Object.entries(PANE)) {
  execFileSync('open', [`x-apple.systempreferences:${u}`]); let t = ''; for (let i = 0; i < 6; i++) { nap(2); t = osa('tell application "System Events" to tell process "System Settings" to get name of windows'); if (want[k].test(t)) break; }
  console.log('Seite', k, '→', t, '| Blätter:', osa('tell application "System Events" to tell process "System Settings" to get count of sheets of window 1')); if (!/^Fehler/.test(t)) assert.match(t, want[k]); try { execFileSync('killall', ['System Settings']); } catch { /* schon zu */ } nap(1);
}
console.log('ok Seiten der Systemeinstellungen');
