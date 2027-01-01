// Was hört "spielton", mit und ohne Electron daneben?
const { app, BrowserWindow } = require('electron'); const { spawn, execFileSync } = require('child_process'); const fs = require('fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const ts = () => new Date().toISOString().slice(11, 23);
const rec = (...a) => new Promise((res) => { const p = spawn('../ton.exe', ['spielton', ...a.map(String)], { windowsHide: true }); let peak = 0; let n = 0; let err = ''; p.stderr.on('data', (d) => { err += d; }); p.stdout.on('data', (d) => { n += d.length; for (let i = 0; i + 1 < d.length; i += 2) peak = Math.max(peak, Math.abs(d.readInt16LE(i)) / 32768); }); p.on('close', () => res(`${peak.toFixed(4)} (${(n / 192000).toFixed(1)} s)${err ? ` ${err.trim()}` : ''}`)); setTimeout(() => p.stdin.end(), 2000); });
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const tone = () => (fs.existsSync('laeuft.txt') ? fs.readFileSync('laeuft.txt', 'utf8').trim() : 'noch nicht'); const pid = () => Number(tone().split(' ')[1]) || 4;
  const round = async (name) => { const q = pid(); const [all, only, notTone, notMe] = await Promise.all([rec(1 << 22), rec(q, 'nur'), rec(q), rec(process.pid)]); console.log(`MESS ${ts()} ${name} | Ton: ${tone()} | alles ${all} | nur Ton ${only} | ohne Ton ${notTone} | ohne Electron ${notMe}`); };
  for (let i = 0; i < 3; i++) await round('Electron still');
  const w = new BrowserWindow({ show: false }); await w.loadURL('about:blank'); await w.webContents.executeJavaScript('{ const c = new AudioContext(); const o = c.createOscillator(); o.connect(c.destination); o.start(); c.resume().then(() => c.state) }', true);
  for (let i = 0; i < 4; i++) await round('Electron toent');
  console.log('MESS eigene', process.pid, process.ppid, '\n' + execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | ? { $_.Name -match 'powershell|electron|node|bash|ton' } | % { \"MESS $($_.ProcessId) von $($_.ParentProcessId) $($_.Name) $($_.CreationDate.ToUniversalTime().ToString('HH:mm:ss'))\" }"], { encoding: 'utf8' })); app.exit(0);
}).catch((e) => { console.log('MESS FEHLER', e); app.exit(1); });
