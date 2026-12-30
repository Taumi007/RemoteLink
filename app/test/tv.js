// Ersatz-Fernseher mit H.264: das Test-Chromium von Playwright hat keinen, Electron schon.
const { app, BrowserWindow } = require('electron'); app.setPath('userData', require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'tv-')));

app.whenReady().then(() => new BrowserWindow({ width: 1280, height: 720, x: 0, y: 0, frame: false, webPreferences: { backgroundThrottling: false, autoplayPolicy: process.env.TV_AUTOPLAY || 'no-user-gesture-required' } }).loadURL(process.env.TV_URL));
