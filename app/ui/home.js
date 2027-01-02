import { $, el, toast } from './dom.js'; import { describe, editProfile } from './profile.js'; import { suggest, MIN } from './password.js'; import { tvList, tvOptions, monitorSelect, soundSelect, linkRow } from './tv.js';
const { call, on } = window.api; let S; let editing = null;
const KIND = { windows: 'Windows-PC', mac: 'Mac', vnc: 'VNC-Server' };
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
const busy = async (b, text, fn) => { const o = b.textContent; b.disabled = true; b.textContent = text; try { return await fn(); } finally { b.disabled = false; b.textContent = o; } };

async function refresh() {
  S = await call('list'); old.clear(); allOld(); $('#ver').textContent = `Version ${S.version}`; $('#theme').value = S.settings.theme; drawOptions();
  const l = [...S.connections].sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
  $('#list').replaceChildren(...(l.length ? l.map(card) : [el('div', { class: 'empty' }, 'Noch keine Verbindung gespeichert. Unten ein gefundenes Gerät auswählen oder „Neue Verbindung“ anklicken.')]));
}
// --- Andere PCs von hier aus aktualisieren ---
const old = new Map(); const allOld = () => { $('#upall').hidden = [...old.values()].filter((o) => o.c.hasPassword).length < 2; };
async function remoteUpdate(c, b) { const n = c.name || c.host; try { const r = await busy(b, 'Wird aktualisiert …', () => call('remote-update', c.id)); toast(r.current ? `„${n}“ hat schon die neueste Version.` : `„${n}“ hat jetzt Version ${r.version}.`, 7000); b.hidden = true; } catch (e) { toast(e.message, 9000); } }
$('#upall').onclick = () => busy($('#upall'), 'Wird aktualisiert …', async () => { for (const o of [...old.values()]) if (o.c.hasPassword) await remoteUpdate(o.c, o.up); await refresh(); });
function card(c) {
  const dot = el('span', { class: 'dot', title: 'wird geprüft' });
  const wake = c.macs?.length ? el('button', { class: 'flat', hidden: true, title: 'PC aus dem Standby holen (Wake-on-LAN)', onclick: guard(async () => { await call('wake', c.id); toast('Wecksignal gesendet. Der PC braucht dafür aktiviertes Wake-on-LAN.'); setTimeout(refresh, 15000); }) }, 'Aufwecken') : null;
  const sub = el('div', { class: 'sub' }, `${KIND[c.type]} · ${c.host}${c.type === 'mac' && !c.ssh ? ' · Bild nicht verschlüsselt (SSH ist aus)' : ''}${S.active.includes(c.id) ? ' · verbunden' : ''}`); const up = el('button', { hidden: true, title: 'Der andere PC lädt die neue Version selbst und baut sie ein' }, 'Aktualisieren');
  up.onclick = () => remoteUpdate(c, up);
  call('reachable', c.id).then((r) => { dot.classList.toggle('on', r.on); dot.title = r.on ? 'erreichbar' : 'nicht erreichbar'; dot.setAttribute('aria-label', dot.title); if (wake) wake.hidden = r.on; if (r.version) sub.append(` · Version ${r.version}`); if (r.old) { up.hidden = !c.hasPassword; old.set(c.id, { c, up }); allOld(); } });
  return el('div', { class: 'item', ondblclick: () => open(c) }, dot, el('div', { class: 'grow' }, el('div', { class: 'name' }, c.name || c.host), sub), wake, up,
    c.type === 'windows' && S.platform !== 'darwin' ? el('button', { class: 'flat', title: 'Der andere PC soll diesen hier steuern', onclick: () => offer(c) }, 'Um Hilfe bitten') : null, el('button', { class: 'flat', onclick: () => edit(c) }, 'Bearbeiten'), el('button', { class: 'flat danger', onclick: guard(async () => { await call('remove', c.id); refresh(); }) }, 'Löschen'), el('button', { class: 'pri', onclick: () => open(c) }, 'Verbinden'));
}
const open = guard(async (c) => {
  let r = await call('connect', c.id);
  if (r.needPassword) {
    $('#pwt').textContent = `Passwort für ${c.name || c.host}`; $('#pwi').value = ''; $('#pwsave').hidden = !S.canEncrypt; $('#pwask').hidden = c.type !== 'windows'; const d = $('#pwd'); d.returnValue = ''; d.showModal(); await new Promise((x) => d.addEventListener('close', x, { once: true })); if (d.returnValue === 'ask') { await call('connect', c.id, undefined, true); refresh(); return; } if (d.returnValue !== 'ok') return;
    const pw = $('#pwi').value; if (S.canEncrypt && $('#pwr').checked) await call('save', { ...c, password: pw }); r = await call('connect', c.id, pw);
  }
  refresh();
});
// Umgekehrte Richtung: Der andere soll diesen PC steuern
const offer = guard(async (d) => {
  const n = d.name || d.host; $('#offt').textContent = `„${n}“ um Hilfe bitten?`; $('#offp').textContent = `Wer dort sitzt, sieht dann deinen Bildschirm und kann diesen PC bedienen. Zuerst stimmt man dort zu, danach fragt Windows hier noch einmal nach und zeigt eine Zahl. Klicke nur auf „Ja“, wenn dort dieselbe Zahl steht.`; const g = $('#offd'); g.returnValue = ''; g.showModal(); await new Promise((x) => g.addEventListener('close', x, { once: true })); if (g.returnValue !== 'ok') return;
  toast(`Warte auf Zustimmung an „${n}“ …`, 60000); await call('offer', { host: d.host, port: d.port }); toast(`„${n}“ hat angenommen. Gleich erscheint hier die Rückfrage mit der Zahl.`, 12000);
});
$('#joinb').onclick = () => { $('#joint').value = ''; $('#joind').showModal(); }; $('#joinx').onclick = () => $('#joind').close();
$('#joinf').addEventListener('submit', (e) => { e.preventDefault(); guard(async () => { await busy($('#joingo'), 'Verbinde …', () => call('join', $('#joint').value)); $('#joind').close(); })(); });
async function scan() {
  const f = $('#found'); f.replaceChildren(el('div', { class: 'empty' }, 'Suche läuft …'));
  const l = (await call('discover')).filter((d) => !S.connections.some((c) => c.host === d.host || c.host.toLowerCase() === d.name.toLowerCase()));
  f.replaceChildren(...(l.length ? l.map((d) => el('div', { class: 'item' }, el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name), el('div', { class: 'sub' }, `${KIND[d.type]} · ${d.host}`)), ...(d.type === 'windows' ? [S.platform !== 'darwin' ? el('button', { class: 'flat', title: 'Der andere PC soll diesen hier steuern', onclick: () => offer(d) }, 'Um Hilfe bitten') : null, el('button', { title: 'Dort muss jemand zustimmen, ein Passwort ist nicht nötig', onclick: guard(() => call('ask-found', d)) }, 'Steuern anfragen')] : []), el('button', { onclick: () => edit({ ...d, id: undefined }) }, 'Hinzufügen'))) : [el('div', { class: 'empty' }, 'Keine weiteren Geräte gefunden. Über VPN funktioniert die Suche meist nicht: dann die IP-Adresse von Hand eintragen.')]));
}

// --- Bearbeiten ---
const F = $('#form').elements;
function typeUi() {
  const t = F.type.value; F.port.placeholder = t === 'windows' ? '5980' : '5900'; $('#fu').hidden = t === 'windows'; $('#ul').textContent = t === 'mac' ? 'Benutzername am Mac (Kurzname)' : 'Benutzername (falls verlangt)'; F.user.required = t === 'mac';
  $('#fs').hidden = t === 'windows'; $('#fsu').hidden = t !== 'vnc' || !F.ssh.checked; $('#sshh').textContent = t === 'mac' ? 'Dann ist auch das Bild verschlüsselt. Dafür am Mac „Entfernte Anmeldung“ einschalten.' : 'Am Ziel muss ein SSH-Server laufen; Passwort wie oben.';
}
function edit(c) {
  editing = c; $('#dt').textContent = c.id ? 'Verbindung bearbeiten' : 'Neue Verbindung'; $('#form').reset(); F.type.value = c.type || 'windows';
  for (const k of ['name', 'host', 'port', 'user', 'sshUser']) F[k].value = c[k] || ''; F.ssh.checked = c.id ? !!c.ssh : (c.type || '') !== 'vnc'; F.password.placeholder = c.hasPassword ? '(gespeichert – nur zum Ändern ausfüllen)' : S.canEncrypt ? '' : 'wird hier nicht gespeichert';
  const pr = S.profiles; F.profile.replaceChildren(el('option', { value: '' }, `Standard (${pr.list.find((p) => p.id === pr.std).name})`), ...pr.list.map((p) => el('option', { value: p.id }, p.name))); F.profile.value = pr.list.some((p) => p.id === c.profile) ? c.profile : ''; $('#ptune').hidden = !c.tune; F.untune.checked = false; $('#diag').hidden = true; typeUi(); $('#dlg').showModal(); (c.host ? F.password : F.host).focus();
}
const collect = () => { const t = F.type.value; const o = { id: editing.id, type: t, name: F.name.value.trim(), host: F.host.value.trim(), port: Number(F.port.value.trim()) || (F.port.value.trim() ? -1 : ''), user: t === 'windows' ? '' : F.user.value.trim(), ssh: t !== 'windows' && F.ssh.checked, sshUser: t === 'vnc' ? F.sshUser.value.trim() : '', profile: F.profile.value, ...(F.untune.checked || F.profile.value !== (editing.profile || '') ? { tune: null } : {}) }; if (F.password.value || !editing.hasPassword) o.password = F.password.value; return o; };
function toType(t) { F.type.value = t; if (t === 'mac') F.ssh.checked = true; if (['5900', '5980'].includes(F.port.value.trim())) F.port.value = ''; typeUi(); } // der Port der anderen Art passt nicht mehr
$('#form').addEventListener('change', (e) => { if (e.target.name === 'type') toType(e.target.value); else typeUi(); });
$('#form').addEventListener('submit', async (e) => { e.preventDefault(); try { await call('save', collect()); $('#dlg').close(); await refresh(); scan(); } catch (x) { show([{ ok: false, label: x.message }]); } });
$('#cancel').onclick = () => $('#dlg').close();
const show = (st) => { $('#diag').hidden = false; $('#diag').replaceChildren(...st.map((s) => el('div', {}, el('span', { class: s.ok ? 'ok' : 'bad' }, s.ok ? '✓' : '✕'), el('span', { class: 'sel' }, s.label, s.hint ? el('div', { class: 'dim' }, s.hint) : null, s.is ? el('button', { type: 'button', onclick: () => { toType(s.is); F.port.value = ''; $('#diag').hidden = true; (F.user.required && !F.user.value ? F.user : F.password).focus(); } }, `Auf „${KIND[s.is]}“ umstellen`) : null)))); $('#diag').scrollIntoView({ block: 'nearest' }); };
$('#test').onclick = () => busy($('#test'), 'Wird getestet …', async () => { try { if (!F.host.value.trim()) throw new Error('Bitte zuerst einen Namen oder eine IP-Adresse eintragen.'); show(await call('diagnose', collect())); } catch (x) { show([{ ok: false, label: x.message }]); } });

// --- Dieser PC ---
// Am Mac: zeigt, was eingeschaltet ist, und öffnet die passende Seite. Einschalten lässt macOS nur dort zu.
function macShare(s) {
  const m = s.mac; const copy = (t, n) => el('div', { class: 'row' }, el('b', { class: 'sel' }, t), el('span', { class: 'dim grow' }, n), el('button', { class: 'flat', onclick: () => { call('copy', t); toast('Kopiert.', 1500); } }, 'Kopieren'));
  const line = (on, name, text, k) => el('div', { class: 'row wrap' }, el('span', { class: `dot${on ? ' on' : ''}` }), el('span', { class: 'grow' }, el('b', {}, `${name}: ${on ? 'ein' : 'aus'}`), el('br'), el('small', { class: 'dim' }, text)), el('button', { class: on ? '' : 'pri', onclick: guard(() => call('share-pane', k)) }, on ? 'Öffnen' : 'Einschalten …'));
  return [el('h1', {}, 'Dieser Mac'), el('div', { class: 'box', id: 'macshare' }, el('h2', { class: m.screen ? 'ok' : 'dim' }, m.screen ? 'Freigabe ist eingeschaltet' : 'Freigabe ist ausgeschaltet'), line(m.screen, 'Bildschirmfreigabe', 'Für Bild, Maus und Tastatur. Unter (i) muss dein Benutzer erlaubt sein.', 'screen'), line(m.ssh, 'Entfernte Anmeldung', 'Verschlüsselt das Bild. Auch für Dateien, Zwischenablage, Video und Ton.', 'ssh'),
    el('div', { class: 'row wrap' }, el('span', { class: 'dot', style: 'visibility:hidden' }), el('span', { class: 'grow' }, el('b', {}, 'Bildschirmaufnahme'), el('br'), el('small', { class: 'dim' }, 'Nur für flüssiges Video und Ton: dort RemoteLink erlauben und neu starten. Kommt die Frage trotzdem wieder, den Eintrag mit „–“ entfernen und neu hinzufügen.')), el('button', { onclick: guard(() => call('share-pane', 'video')) }, 'Öffnen')), el('p', { class: 'dim' }, 'Die Knöpfe öffnen die Systemeinstellungen. Einschalten lässt macOS nur dort zu.')),
  el('div', { class: 'box' }, el('h2', {}, 'So verbindest du dich von einem anderen Gerät'), el('p', {}, 'Dort „Neue Verbindung“ wählen und als Art „Mac“ einstellen. Ein eigenes Passwort gibt es nicht, es gilt das deines Benutzers an diesem Mac.'), ...s.addresses.map((a) => copy(a.address, `Adresse (${a.name})`)), copy(m.user, 'Benutzername'))];
}
window.addEventListener('focus', () => { if ($('#macshare') && !$('#share').hidden) shareTab().catch(() => {}); }); // zurück aus den Systemeinstellungen
async function shareTab() {
  const b = $('#share'); const s = await call('share-status'); const kids = [el('h1', {}, 'Dieser PC')];
  if (s.mac) { b.replaceChildren(...macShare(s)); return; }
  if (!s.supported) { b.replaceChildren(...kids, el('div', { class: 'box' }, el('h2', {}, 'Hier nicht verfügbar'), el('p', {}, 'Die Freigabe gibt es nur für Windows und Mac.'))); return; }
  const state = s.running && s.answering ? ['ok', 'Freigabe ist eingeschaltet'] : s.installed ? ['bad', s.running ? 'Der Dienst läuft, antwortet aber noch nicht' : 'Freigabe ist eingerichtet, läuft aber nicht'] : ['dim', 'Freigabe ist ausgeschaltet'];
  kids.push(el('div', { class: 'box' }, el('div', { class: 'row' }, el('span', { class: `dot${s.answering ? ' on' : ''}` }), el('h2', { class: state[0] }, state[1])),
    el('p', {}, 'So erreicht man diesen PC:'), ...[{ address: s.name, name: 'Name im Heimnetz' }, ...s.addresses].map((a) => el('div', { class: 'row' }, el('b', { class: 'sel' }, a.address), el('span', { class: 'dim grow' }, a.name), el('button', { class: 'flat', onclick: () => { call('copy', a.address); toast('Kopiert.', 1500); } }, 'Kopieren')))));
  const pw = el('input', { type: 'password', autocomplete: 'new-password', minLength: MIN, required: true }); const pw2 = el('input', { type: 'password', autocomplete: 'new-password', required: true }); const port = el('input', { value: s.port, inputMode: 'numeric' }); const o = s.options || {}; const box = (v) => el('input', { type: 'checkbox', checked: !!v }); const vo = box(o.viewOnly); const ask = box(o.allowAsk); const ses = box(o.allowSession); const log = box(o.notify); const pan = box(o.panel); const go = el('button', { class: 'pri' }, s.installed ? 'Neues Passwort übernehmen' : 'Freigabe einschalten');
  const sug = el('button', { type: 'button' }, 'Sicheres Passwort vorschlagen und kopieren'); sug.onclick = guard(async () => { const p = suggest(); pw.type = 'text'; pw.value = p; pw2.value = p; await call('copy', p); toast('Kopiert. Füge es auf den Geräten ein, die diesen PC steuern sollen.', 7000); });
  const act = (btn, t, fn, done) => guard(async () => { await busy(btn, t, fn); toast(done); setTimeout(() => shareTab().catch(() => {}), 1500); await shareTab(); });
  const check = (i, t, h) => el('label', { class: 'c' }, i, el('span', {}, t, h ? el('br') : null, h ? el('small', { class: 'dim' }, h) : null));
  const checks = [check(ses, 'Fernsteuern ohne Passwort nach Rückfrage', 'Auf diesem PC erscheint ein Fenster mit einer Zahl. Erst nach „Ja“ beginnt die Sitzung. Jedes Gerät im Netz kann so eine Anfrage schicken, auch umgekehrt: dass du dessen Bildschirm steuern sollst.'), check(ask, 'Fernseher dürfen anfragen', 'Startet Home Assistant die Anzeige, fragt dieser PC vorher nach. Ohne Haken wird das abgelehnt.'), check(log, 'Anmeldungen melden und aufschreiben', 'Verbindet sich jemand, erscheint hier kurz eine Meldung. Falsche Passwörter werden ebenfalls notiert, und die Sperre danach wird mit jedem Versuch länger (höchstens 15 Minuten, nur für dieses Gerät).'), check(pan, 'Immer anzeigen, wer verbunden ist', 'Ein kleines Fenster mit Chat und „Trennen“ erscheint bei jeder Verbindung. Ohne Haken nur bei Sitzungen ohne Passwort. Für Spiele und Bildschirmwände besser auslassen.'), check(vo, 'Nur zuschauen erlauben (keine Maus, Tastatur und Dateien)')];
  const flags = () => ({ viewOnly: vo.checked, allowAsk: ask.checked, allowSession: ses.checked, notify: log.checked, panel: pan.checked });
  if (s.installed && s.options) { const sv = el('button', { class: 'pri' }, 'Übernehmen'); sv.onclick = act(sv, 'Wird übernommen …', () => call('share-configure', flags()), 'Einstellungen übernommen.'); kids.push(el('div', { class: 'box' }, el('h2', {}, 'Erlaubnisse'), ...checks, el('div', { class: 'row' }, sv, el('span', { class: 'dim' }, 'Das Passwort bleibt gleich.')))); }
  if (s.answering && !s.outdated && o.notify) kids.push(await loginBox());
  if (s.answering && !s.outdated) kids.push(await inviteBox());
  const f = el('form', { class: 'box' }, el('h2', {}, s.installed ? 'Passwort ändern' : 'Einschalten'), el('p', { class: 'dim' }, 'Mit diesem Passwort kann man den PC im lokalen Netz oder über VPN voll bedienen, auch am Sperrbildschirm. Mindestens 14 Zeichen. Du musst es dir nicht merken: RemoteLink speichert es auf deinen anderen Geräten verschlüsselt.'), s.installed && o.strong === false ? el('p', { class: 'bad' }, 'Das jetzige Passwort stammt noch aus der Zeit mit kürzerer Mindestlänge. Es gilt weiter, ein neues ist aber sicherer. Am einfachsten geht das beim Fernsteuern dieses PCs: Dann merkt sich das andere Gerät gleich das neue.') : null, el('div', { class: 'row' }, sug), el('label', { class: 'f' }, el('span', {}, 'Passwort'), pw), el('label', { class: 'f' }, el('span', {}, 'Passwort wiederholen'), pw2), el('label', { class: 'f' }, el('span', {}, 'Port (nur bei Bedarf ändern)'), port), ...(s.installed ? [] : checks), el('div', { class: 'row' }, go));
  f.addEventListener('submit', (e) => { e.preventDefault(); if (pw.value !== pw2.value) { toast('Die beiden Passwörter sind verschieden.'); return; } act(go, 'Wird eingerichtet …', () => call('share-install', { password: pw.value, port: port.value, ...flags() }), 'Fertig. Dieser PC ist jetzt freigegeben.')(); });
  kids.push(f);
  if (s.installed) { const u = el('button', {}, 'Server aktualisieren / neu starten'); u.onclick = act(u, 'Läuft …', () => call('share-update'), 'Server läuft in der aktuellen Version.'); const r = el('button', { class: 'danger' }, 'Freigabe entfernen'); r.onclick = act(r, 'Läuft …', () => call('share-uninstall'), 'Erledigt.'); kids.push(el('div', { class: 'row' }, u, r)); }
  b.replaceChildren(...kids);
}
// Wer ist gerade mit diesem PC verbunden, wer ist ausgesperrt?
function people(s) {
  const b = $('#here'); b.hidden = !s.list.length && !s.bars.length; const act = (ch, ...a) => () => call(ch, ...a).catch((e) => toast(e.message)); const min = (t) => Math.max(1, Math.ceil((t - Date.now()) / 60000));
  b.replaceChildren(el('h2', {}, s.list.length ? 'Gerade mit diesem PC verbunden' : 'Auf diesem PC gesperrt'), ...s.list.map((v) => el('div', { class: 'row wrap' }, el('span', { class: 'dot on' }), el('span', { class: 'grow sel' }, v.name ? `${v.name} (${v.host})` : v.host, v.control ? '' : ', sieht nur zu'), el('button', { onclick: act('panel-end', v.id, 10) }, '10 min sperren'), el('button', { class: 'danger', onclick: act('panel-end', v.id, 0) }, 'Trennen'))),
    ...s.bars.map((x) => el('div', { class: 'row wrap' }, el('span', { class: 'grow sel dim' }, `${x.name ? `${x.name} (${x.host})` : x.host}: noch ${min(x.until)} min gesperrt`), el('button', { onclick: act('panel-unbar', x.host) }, 'Sperre aufheben'))), s.list.length ? el('p', { class: 'dim' }, 'Strg + Alt + Umschalt + Ende trennt auf diesem PC jederzeit alle Verbindungen.') : '');
}
const WHAT = { an: 'verbunden', ab: 'getrennt', falsch: 'falsches Passwort', passwort: 'Passwort geändert' };
async function loginBox() {
  const l = (await call('share-logins').catch(() => [])).slice(-40).reverse(); const dur = (n) => (n < 90 ? `${n} s` : n < 5400 ? `${Math.round(n / 60)} min` : `${(n / 3600).toFixed(1).replace('.', ',')} h`);
  const row = (x) => el('div', { class: 'row' }, el('span', { class: 'dim' }, new Date(x.at * 1000).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' })), el('span', { class: `grow sel${x.what === 'falsch' ? ' bad' : ''}` }, `${x.name ? `${x.name} (${x.host})` : x.host}: ${WHAT[x.what] || x.what}${x.what === 'ab' ? ` nach ${dur(x.n || 0)}` : x.n > 1 ? `, ${x.n}-mal` : ''}`));
  return el('details', { class: 'box', id: 'logins' }, el('summary', {}, 'Letzte Anmeldungen'), ...(l.length ? l.map(row) : [el('p', { class: 'dim' }, 'Noch keine.')]));
}
async function inviteBox() {
  const time = el('select', { 'aria-label': 'Gültig für' }, ...[[15, '15 Minuten'], [60, '1 Stunde'], [480, '8 Stunden'], [1440, '24 Stunden']].map(([v, t]) => el('option', { value: v }, t))); time.value = '60'; const view = el('input', { type: 'checkbox' }); const go = el('button', { class: 'pri' }, 'Einladungslink kopieren'); const rev = el('button', { class: 'flat danger' }, 'Alle zurückziehen'); const st = el('span', { class: 'dim grow' });
  const draw = async () => { const r = await call('invite-status').catch(() => null); if (!r) return; rev.hidden = !(r.open + r.used); st.textContent = [r.open && `${r.open} offen`, r.used && `${r.used} angenommen`].filter(Boolean).join(', '); };
  go.onclick = guard(async () => { await busy(go, 'Bitte bestätigen …', () => call('invite', { minutes: Number(time.value), view: view.checked })); toast('Einladung kopiert. Füge sie in eine Nachricht ein.'); await draw(); }); rev.onclick = guard(async () => { await call('invite-revoke'); toast('Einladungen zurückgezogen, Verbindungen darüber sind getrennt.'); await draw(); }); await draw();
  return el('div', { class: 'box', id: 'invite' }, el('h2', {}, 'Jemanden einladen'), el('p', { class: 'dim' }, 'Der Link öffnet RemoteLink auf dem anderen Gerät und verbindet es ohne Passwort mit diesem PC. Er gilt für ein einziges Gerät und nur im gleichen Netz oder über VPN. Wer ihn zuerst öffnet, bekommt Zugriff, also nur direkt an die richtige Person schicken.'), el('label', { class: 'f' }, el('span', {}, 'Muss angenommen werden innerhalb von'), time), el('label', { class: 'c' }, view, el('span', {}, 'Nur zusehen lassen')), el('div', { class: 'row' }, go, st, rev));
}
// --- Fernseher ---
async function tvTab() {
  const b = $('#tv'); const s = await call('tv-state'); const head = el('h1', {}, 'Auf Fernseher zeigen');
  const ha = el('details', { class: 'box' }, el('summary', {}, s.configured ? 'Home Assistant ist verbunden' : 'Fernseher über Home Assistant (Restaurant Signage)'));
  if (s.configured) { const off = el('button', {}, 'Home Assistant trennen'); off.onclick = guard(async () => { await call('tv-forget'); await tvTab(); }); ha.append(el('div', { class: 'row' }, off)); } else {
    const u = el('input', { required: true, value: s.url, placeholder: 'z. B. 192.168.1.10', spellcheck: false }); const k = el('input', { type: 'password', required: true, autocomplete: 'off' }); const go = el('button', { class: 'pri' }, 'Verbinden');
    const f = el('form', {}, el('p', { class: 'dim' }, 'Die Integration „Restaurant Signage“ steuert die Fernseher. Den Schlüssel erzeugst du dort in den Einstellungen unter „RemoteLink“.'), el('label', { class: 'f' }, el('span', {}, 'Adresse von Home Assistant'), u), el('label', { class: 'f' }, el('span', {}, 'Schlüssel'), k), el('div', { class: 'row' }, go));
    f.addEventListener('submit', (e) => { e.preventDefault(); guard(async () => { await busy(go, 'Wird geprüft …', () => call('tv-configure', { url: u.value.trim(), key: k.value })); await tvTab(); })(); }); ha.append(f);
  }
  const ip = el('input', { required: true, placeholder: 'z. B. 192.168.1.20', spellcheck: false, 'aria-label': 'IP-Adresse des Fernsehers' }); const addb = el('button', {}, 'Hinzufügen'); const more = el('form', { class: 'row' }, el('div', { class: 'grow' }, ip), addb);
  more.addEventListener('submit', (e) => { e.preventDefault(); guard(async () => { await busy(addb, 'Wird gesucht …', () => call('tv-add', ip.value)); ip.value = ''; await load(); })(); });
  const mira = el('button', {}, 'Windows-Anzeige verbinden (Miracast)'); mira.onclick = guard(() => call('tv-miracast'));
  const extra = el('details', { class: 'box' }, el('summary', {}, 'Fernseher fehlt in der Liste?'), el('p', { class: 'dim' }, 'Steht ein Gerät mit Google Cast in einem anderen Netzbereich, trage hier seine IP-Adresse ein.'), more, S.platform === 'win32' ? el('p', { class: 'dim' }, 'Viele Fernseher, auch Samsung mit „Smart View“, nehmen das Bild außerdem über die eingebaute Windows-Funktion an. Dafür braucht der PC WLAN.') : '', S.platform === 'win32' ? el('div', { class: 'row' }, mira) : '');
  const plog = el('button', {}, 'AirPlay-Protokoll kopieren'); plog.onclick = guard(async () => { await call('tv-log'); toast('Protokoll kopiert. Darin stehen Modell und Adresse des Fernsehers, aber keine PIN und kein Schlüssel.', 8000); }); extra.append(el('p', { class: 'dim' }, 'AirPlay ist neu und noch nicht mit vielen Fernsehern erprobt. Klappt es nicht, hilft das Protokoll bei der Fehlersuche.'), el('div', { class: 'row' }, plog));
  let load; const list = el('div', { class: 'list' }, el('div', { class: 'empty' }, 'Wird geladen …')); const src = el('div', { class: 'box' }); const sound = el('div', { class: 'grow' }); const sonos = el('p', { hidden: true }); const save = (o) => call('tv-options', o);
  const rel = el('button', {}, 'Neu laden');
  b.replaceChildren(head, src, el('div', { class: 'row' }, el('h2', { class: 'grow' }, 'Fernseher'), rel), list, el('p', { class: 'dim' }, 'Fernseher aus Home Assistant holen sich das Bild direkt von diesem PC. Es wird im eigenen Netz unverschlüsselt übertragen. Der Link gilt nur für diesen einen Fernseher. Zu Geräten mit Google Cast oder AirPlay schickt es diese App verschlüsselt, sie muss dafür weiterlaufen (auch im Infobereich).'), extra, ha);
  const mon = await monitorSelect(call);
  src.replaceChildren(mon ? el('label', { class: 'f' }, el('span', {}, 'Von diesem PC zeigen'), mon) : el('p', {}, 'Damit dieser PC gezeigt werden kann, muss die Freigabe unter „Dieser PC“ eingeschaltet und aktuell sein.'), mon ? linkRow(call, () => ({ monitor: mon.value })) : '', el('div', { class: 'row wrap' }, sound, ...tvOptions(s.options, save)), sonos,
    el('p', { class: 'dim' }, 'Diese Einstellungen gelten ab der nächsten Übertragung, auch von anderen PCs. Über Sonos kommt der Ton etwas später: rund eine halbe Sekunde, wenn dieser PC den Lautsprecher selbst erreicht, sonst über Home Assistant mehrere Sekunden.'), el('p', { class: 'dim' }, 'Einen anderen PC zeigst du, indem du dich mit ihm verbindest und dort „Optionen“ → „Auf Fernseher zeigen“ wählst.'));
  let drawn = ''; const got = (r) => { const k = JSON.stringify([r.speakers, r.sonos]); if (k !== drawn) { drawn = k; sound.replaceChildren(soundSelect(s.options, r.speakers, async (o) => { s.options = await save(o); })); sonos.textContent = r.sonos; sonos.hidden = !r.sonos; } };
  const fail = (e) => list.replaceChildren(el('div', { class: 'empty bad' }, e.message)); load = () => tvList(call, list, () => ({ monitor: mon ? mon.value : '' }), got).catch(fail); rel.onclick = load; await load();
}
// --- Updates ---
function drawUpdate(u) {
  const b = $('#upd'); const st = { idle: 'Noch nicht gesucht.', current: 'Du hast die neueste Version.', error: u.error, available: `Version ${u.version}${u.beta ? ' (Beta)' : ''} ist verfügbar.`, loading: `Version ${u.version} wird geladen: ${u.percent} %`, ready: `Version ${u.version} ist bereit.` }[u.state];
  $('#ust').textContent = `Installiert: ${u.current}. ${st}`; $('#uchk').disabled = ['loading', 'ready'].includes(u.state); b.hidden = !['available', 'loading', 'ready'].includes(u.state); if (b.hidden) return;
  b.replaceChildren(el('div', { class: 'row' }, el('span', { class: 'grow' }, st, u.error ? el('div', { class: 'bad' }, u.error) : null), u.state === 'available' ? el('button', { class: 'pri', onclick: guard(() => call('update-install')) }, u.auto ? 'Herunterladen' : 'Auf GitHub öffnen') : u.state === 'ready' ? el('button', { class: 'pri', onclick: guard(() => call('update-restart')) }, 'Installieren und neu starten') : null), u.state === 'loading' ? el('progress', { max: 100, value: u.percent }) : '');
}
// Der Dienst läuft getrennt von der App und braucht für ein Update die Windows-Rückfrage
async function serverNote() {
  const s = await call('share-status'); const b = $('#srvupd'); b.hidden = !s.outdated; if (!s.outdated) return;
  const go = el('button', { class: 'pri' }, 'Server aktualisieren'); go.onclick = guard(async () => { await busy(go, 'Läuft …', () => call('share-update')); toast('Server ist aktuell.'); b.hidden = true; });
  b.replaceChildren(el('div', { class: 'row' }, el('span', { class: 'grow' }, `Der Server auf diesem PC ist noch Version ${s.version}.`), go));
}
$('#uchk').onclick = guard(() => busy($('#uchk'), 'Suche …', async () => drawUpdate(await call('update-check'))));
// --- Einstellungen ---
const FEAT = [['share', 'Diesen PC freigeben', 'Tab „Dieser PC“. Eine laufende Freigabe bleibt, bis du sie dort entfernst.'], ['files', 'Dateien übertragen'], ['tv', 'Auf Fernseher zeigen', 'Über Home Assistant mit Restaurant Signage'], ['sonos', 'Ton auf Sonos ausgeben', 'Den Lautsprecher wählst du unter „Fernseher“ → „Ton“. Gefunden werden Lautsprecher im eigenen Netz und die aus Home Assistant.'], ['tray', 'Symbol im Infobereich']];
function drawProfiles() {
  const { list, std } = S.profiles; const users = (id) => S.connections.filter((c) => (c.profile || '') === id).map((c) => c.name || c.host);
  const change = guard(async (p) => { const r = await editProfile(p, { removable: list.length > 1 }); if (r?.remove) await call('profile-del', p.id); else if (r) await call('profile-put', r.profile); });
  $('#profs').replaceChildren(...list.map((p) => { const i = el('input', { type: 'radio', name: 'std', checked: p.id === std, title: 'Als Standard verwenden' }); i.onchange = guard(() => call('profile-std', p.id)); const u = users(p.id); return el('div', { class: 'item' }, i, el('div', { class: 'grow' }, el('div', { class: 'name' }, p.name, p.id === std && el('span', { class: 'dim' }, '  Standard')), el('div', { class: 'sub' }, describe(p), u.length > 0 && ` · für ${u.join(', ')}`)), el('button', { class: 'flat', onclick: () => change(p) }, 'Bearbeiten')); }));
}
$('#pnew').onclick = guard(async () => { const r = await editProfile({ mode: 'work', quality: 7, video: 'auto', height: 0, fps: 0, kbit: 0, name: '' }, { removable: false, title: 'Neues Profil' }); if (r) await call('profile-put', r.profile); });
$('#preset').onclick = guard(async () => { await call('profiles-reset'); toast('Die Profile sind wieder wie am Anfang.'); });
function drawOptions() {
  drawProfiles();
  const o = S.settings; const f = o.features; $('#updates').value = o.updates; $('#autostart').checked = o.autostart; $('#beta').checked = !!o.beta; $('#stay').checked = o.stay; $('#trayopts').hidden = !f.tray; const win = S.platform === 'win32'; $('#updates').querySelector('[value=auto]').hidden = S.platform === 'linux';
  $('#feats').replaceChildren(...FEAT.map(([k, t, h]) => { const i = el('input', { type: 'checkbox', checked: f[k], name: k }); i.onchange = guard(async () => { await call('features', { [k]: i.checked }); await refresh(); }); return el('label', { class: 'c' }, i, el('span', {}, t, h ? el('br') : null, h ? el('small', { class: 'dim' }, h) : null)); }));
  const tab = document.querySelector('[data-tab=share]'); tab.hidden = !f.share; if (S.platform === 'darwin') tab.textContent = 'Dieser Mac'; document.querySelector('[data-tab=tv]').hidden = !f.tv;
}
$('#updates').onchange = guard(() => call('settings', { updates: $('#updates').value })); for (const k of ['autostart', 'stay']) $(`#${k}`).onchange = guard(() => call('settings', { [k]: $(`#${k}`).checked }));
$('#beta').onchange = guard(async () => { await call('settings', { beta: $('#beta').checked }); drawUpdate(await call('update-check')); });
call('update-state').then(drawUpdate); serverNote().catch(() => {});
for (const n of document.querySelectorAll('nav button')) n.onclick = guard(async () => { for (const m of document.querySelectorAll('nav button')) if (m === n) m.setAttribute('aria-current', 'page'); else m.removeAttribute('aria-current'); for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== n.dataset.tab; if (n.dataset.tab === 'share') await shareTab(); if (n.dataset.tab === 'tv') await tvTab(); });
$('#add').onclick = () => edit({ type: 'windows' }); $('#scan').onclick = guard(scan); $('#theme').onchange = guard(() => call('settings', { theme: $('#theme').value })); on('home', (ev, d) => { if (ev === 'update') drawUpdate(d); else if (ev === 'people') people(d); else if (ev === 'panel-error') toast(d, 7000); else { if (ev === 'moved') { toast(d.map((x) => `„${x.name}“ hat jetzt die Adresse ${x.host}.`).join(' '), 8000); refresh().then(scan); } else refresh(); } });
let last = 0; window.addEventListener('focus', () => { if (Date.now() - last > 15000) { last = Date.now(); refresh(); } });
refresh().then(scan).catch((e) => toast(e.message));
call('panel-init').then(people).catch(() => {});
