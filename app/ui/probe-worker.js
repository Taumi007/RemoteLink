// Liest für die Messung der Eingabe einen Bildpunkt aus, ohne die Oberfläche aufzuhalten
const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: false, alpha: false });
onmessage = ({ data: [k, f, x, y] }) => { let v = NaN; try { c.drawImage(f, x, y, 1, 1, 0, 0, 1, 1); const p = c.getImageData(0, 0, 1, 1).data; v = (p[0] + p[1] + p[2]) / 3; } catch {} f.close(); postMessage([k, v]); };
