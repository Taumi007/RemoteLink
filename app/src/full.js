'use strict';
// Vollbild am Mac: Das des Systems lässt je nach Einstellung die Menüleiste stehen und schiebt oben die Fensterknöpfe ein.
// Das einfache Vollbild füllt den Bildschirm ganz, die Menüleiste kommt nur, wenn die Maus oben anstößt.
function toggle(win, tell) {
  if (win.isFullScreen()) { win.setFullScreen(false); return; } const on = !win.isSimpleFullScreen(); win.setSimpleFullScreen(on); tell(on);
}
// Beim Schließen muss die Menüleiste wiederkommen
const release = (win) => { if (process.platform === 'darwin' && win.isSimpleFullScreen()) win.setSimpleFullScreen(false); };
module.exports = { toggle, release };
