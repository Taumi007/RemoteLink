// Vollbild-Anzeige auf einem Fernseher. Wird mit app/build/castpage.js zu cast.js gebündelt.
import RFB from '../../app/node_modules/@novnc/novnc/core/rfb.js';
import { support, player } from './video.mjs';
const text = document.getElementById('t'); const screen = document.getElementById('s');
const tell = (s) => { if (window.parent !== window) window.parent.postMessage({ remotelink: s }, '*'); };
const params = new URLSearchParams(location.search); const name = params.get('name');
let video = support.video; const url = () => `ws://${location.host}${location.pathname}/ws?video=${video ? 1 : 0}&audio=${support.audio ? 1 : 0}${name ? `&name=${encodeURIComponent(name)}` : ''}`;
let lost = 0; let tries = 0; let over = false;
const show = (t) => { text.textContent = t; };
function end(state, t) { over = true; screen.textContent = ''; show(t); tell(state); }
function connect() {
  const ws = new WebSocket(url()); ws.binaryType = 'arraybuffer'; let rfb = null; let pl = null;
  const closed = (e) => {
    if (over) return; if (pl) { pl.stop(); pl = null; } if (rfb) { rfb = null; screen.textContent = ''; }
    if (e.code === 4000) { end('ended', 'Übertragung beendet'); return; }
    if (e.code === 4001) { end('denied', 'Nicht erlaubt'); return; }
    if (e.code === 4002) { setTimeout(connect, 300); return; } // Server wechselt zwischen Video und Einzelbildern
    if (!lost) lost = Date.now();
    if (Date.now() - lost > 60000) { end('ended', 'Verbindung verloren'); return; }
    show('Verbindung wird wiederhergestellt …'); setTimeout(connect, Math.min(1000 * 2 ** tries++, 8000));
  };
  ws.addEventListener('close', closed);
  const live = () => { lost = 0; tries = 0; show(''); tell('playing'); };
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') { if (pl) pl.data(e.data); return; }
    if (e.data === 'video') {
      pl = player(screen, { playing: () => { if (text.textContent || lost) live(); }, report: (s) => { if (ws.readyState === 1 && s.w) ws.send(JSON.stringify(s)); }, failed: (x) => { console.log('Video:', x && x.message); video = false; ws.close(); } });
      return;
    }
    if (e.data === 'waiting') { show('Bitte am PC erlauben …'); tell('waiting'); return; }
    // ab hier spricht der Server RFB
    rfb = new RFB(screen, ws, { shared: true }); rfb.viewOnly = true; rfb.scaleViewport = true; rfb.background = '#000'; rfb.qualityLevel = 8; rfb.focusOnClick = false;
    rfb.addEventListener('connect', live);
  };
}
show('Verbindung wird aufgebaut …'); tell('waiting'); connect();
