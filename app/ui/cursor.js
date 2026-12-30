// Der Zeiger kommt in Bildpunkten des anderen PCs (bei 200 % Windows-Skalierung z. B. 64 × 64). Er wird im
// gleichen Verhältnis verkleinert wie das Bild, aber nie winzig, und bleibt auf feinen Bildschirmen scharf.
export function cursorScale(w, h, view) { return Math.min(1, Math.max(view, Math.min(1, 24 / Math.max(w, h)))); }
export function cursorCss(rgba, hx, hy, w, h, view, dpr) {
  const k = cursorScale(w, h, view); const W = Math.max(1, Math.round(w * k)); const H = Math.max(1, Math.round(h * k));
  const src = new OffscreenCanvas(w, h); src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const c = document.createElement('canvas'); c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
  return `image-set(url("${c.toDataURL()}") ${dpr}x) ${Math.min(W - 1, Math.round(hx * k))} ${Math.min(H - 1, Math.round(hy * k))}, default`;
}
export function hookCursor(r) {
  const cur = r._cursor; const orig = cur.change; let seen = '';
  cur.change = function change(rgba, hx, hy, w, h) { orig.call(this, rgba, hx, hy, w, h); if (w && h) this._target.style.cursor = cursorCss(rgba, hx, hy, w, h, r._display.scale, window.devicePixelRatio); };
  return () => { const k = `${r._display.scale}|${window.devicePixelRatio}`; if (k !== seen) { seen = k; r._refreshCursor(); } };
}
