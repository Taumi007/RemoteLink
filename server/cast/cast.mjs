// Vollbild-Anzeige auf einem Fernseher. Wird mit app/build/castpage.js zu cast.js gebündelt.
import RFB from '../../app/node_modules/@novnc/novnc/core/rfb.js';
const text = document.getElementById('t'); const screen = document.getElementById('s');
const tell = (s) => { if (window.parent !== window) window.parent.postMessage({ remotelink: s }, '*'); };
const params = new URLSearchParams(location.search); const name = params.get('name');
const url = `ws://${location.host}${location.pathname}/ws${name ? `?name=${encodeURIComponent(name)}` : ''}`;
let lost = 0; let tries = 0; let over = false;
const show = (t) => { text.textContent = t; };
function end(state, t) { over = true; screen.textContent = ''; show(t); tell(state); }
function connect() {
  const ws = new WebSocket(url); ws.binaryType = 'arraybuffer'; let rfb = null;
  const closed = (e) => {
    if (over) return; if (rfb) { rfb = null; screen.textContent = ''; }
    if (e.code === 4000) { end('ended', 'Übertragung beendet'); return; }
    if (e.code === 4001) { end('denied', 'Nicht erlaubt'); return; }
    if (!lost) lost = Date.now();
    if (Date.now() - lost > 60000) { end('ended', 'Verbindung verloren'); return; }
    show('Verbindung wird wiederhergestellt …'); setTimeout(connect, Math.min(1000 * 2 ** tries++, 8000));
  };
  ws.addEventListener('close', closed);
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    if (e.data === 'waiting') { show('Bitte am PC erlauben …'); tell('waiting'); return; }
    // ab hier spricht der Server RFB
    rfb = new RFB(screen, ws, { shared: true }); rfb.viewOnly = true; rfb.scaleViewport = true; rfb.background = '#000'; rfb.qualityLevel = 8; rfb.focusOnClick = false;
    rfb.addEventListener('connect', () => { lost = 0; tries = 0; show(''); tell('playing'); });
  };
}
show('Verbindung wird aufgebaut …'); connect();
