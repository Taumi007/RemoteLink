const { call } = window.api; const s = await call('rec-status'); const t = document.querySelector('#t');
const draw = () => { const n = Math.max(0, Math.floor((Date.now() - s.since) / 1000)); t.textContent = `${n >= 3600 ? `${Math.floor(n / 3600)}:` : ''}${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
draw(); setInterval(draw, 500); document.querySelector('#stop').onclick = () => call('rec-stop').catch(() => {});
