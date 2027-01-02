// Auf dem Mac, mit Electron gestartet: Wie viele Mausbewegungen kommen in der Seite an, mit und ohne Zusammenfassen durch macOS?
const { app, BrowserWindow } = require('electron'); const { execFileSync, execFile } = require('child_process'); const assert = require('node:assert'); const os = require('os'); const path = require('path'); const nap = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const M = require(path.join(__dirname, '../mac/bin/remotelink-maus.node')); const exe = path.join(os.tmpdir(), 'rl-maus'); execFileSync('xcrun', ['swiftc', '-O', path.join(__dirname, 'maus.swift'), '-o', exe]);
  const w = new BrowserWindow({ x: 100, y: 100, width: 900, height: 700, webPreferences: { backgroundThrottling: false } }); await w.loadURL('data:text/html,<body style="background:teal"><canvas id=c width=800 height=600></canvas><script>let raw=0,move=0,hz=0,lock=0;addEventListener("pointerrawupdate",()=>raw++);addEventListener("mousemove",()=>move++);(function f(){hz++;requestAnimationFrame(f)})()</script>'); app.focus({ steal: true }); w.focus(); await nap(1500);
  const run = async (each, lock) => {
    M.each(each); const got = await w.webContents.executeJavaScript(lock ? 'c.requestPointerLock({unadjustedMovement:true}).then(()=>!!document.pointerLockElement,(e)=>String(e))' : 'document.exitPointerLock(),false', true); await nap(400);
    const a = M.count(); await w.webContents.executeJavaScript('raw=move=hz=0'); const sent = Number(await new Promise((res, rej) => execFile(exe, ['500', '3'], (e, o) => (e ? rej(e) : res(o))))); await nap(300); const r = await w.webContents.executeJavaScript('({raw,move,hz})'); const b = M.count(); const o = { einzeln: each, gefangen: got, geschickt: sent, macOS: b.mac - a.mac, App: b.app - a.app, ...r }; console.log(JSON.stringify(o)); return o;
  };
  const free = await run(false, false); await run(true, false); const off = await run(false, true); const on = await run(true, true); M.each(false); app.exit(0); void free; void off; assert(on);
}).catch((e) => { console.error('FEHLER', e.message); app.exit(1); });
