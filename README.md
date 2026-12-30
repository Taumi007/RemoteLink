# RemoteLink – Anleitung

Fernsteuerung für Windows-PCs und Macs im eigenen Netz oder über VPN. Kein Konto, kein Abo, keine Cloud.

## Windows installieren
1. Installer starten: `RemoteLink-Setup-…-x64.exe` für normale PCs (Intel/AMD), `…-arm64.exe` für PCs mit ARM-Prozessor (Snapdragon). Windows warnt eventuell vor einem unbekannten Herausgeber, weil das Programm keine gekaufte Signatur hat: „Weitere Informationen“ → „Trotzdem ausführen“.
2. Alternative ohne Installation: ZIP entpacken und `RemoteLink.exe` starten.

## Updates
RemoteLink sucht beim Start und alle 12 Stunden auf GitHub nach einer neuen Version (abschaltbar unter Einstellungen). Installiert wird erst nach Klick. Die portable Version und der Mac öffnen stattdessen die Download-Seite. Läuft auf dem PC auch der Server, bietet RemoteLink danach an, ihn ebenfalls zu aktualisieren.

## Einen Windows-PC freigeben
1. Auf diesem PC RemoteLink öffnen → **Dieser PC**.
2. Passwort festlegen (mindestens 8 Zeichen) → **Freigabe einschalten** → Windows-Rückfrage bestätigen.
3. Der Server startet ab jetzt mit Windows, auch vor der Anmeldung.

## Mini-Server für alte PCs (ab Windows 7, auch 32 Bit)
Die App selbst braucht Windows 10 oder neuer. Für ältere PCs gibt es `RemoteLink-Mini-Server-…-Windows7.exe`: eine einzelne kleine Datei, mit der sich der PC fernsteuern **lässt**.
1. Datei auf dem alten PC starten und die Windows-Rückfrage bestätigen.
2. Passwort zweimal eingeben → **Freigabe einschalten**. Das Fenster zeigt danach die Adresse des PCs.
3. In RemoteLink auf deinem PC wie jeden anderen Windows-PC verbinden.

Bild, Maus, Tastatur, Zwischenablage und Dateiübertragung funktionieren wie beim normalen Server. Er arbeitet mit niedriger Priorität und weniger Bildern pro Sekunde, damit andere Programme Vorrang haben. Ton wird nicht übertragen. Der Mini-Server aktualisiert sich nicht selbst: neue Datei starten → **Aktualisieren**. Entfernen geht im selben Fenster.

Windows 7 bekommt keine Sicherheitsupdates mehr. Solche PCs nur im eigenen Netz betreiben und nie direkt aus dem Internet erreichbar machen.

## Einen Mac freigeben
Systemeinstellungen → Allgemein → Teilen:
- **Bildschirmfreigabe** einschalten, unter (i) deinen Benutzer erlauben.
- **Entfernte Anmeldung** einschalten (für Dateien, Zwischenablage und Monitorliste).

In RemoteLink den Kurznamen des Benutzers verwenden, also den Namen des Benutzerordners.

## RemoteLink auf dem Mac verwenden
1. ZIP öffnen (`arm64` für Macs mit M-Chip, `x64` für Intel) und das Programm in „Programme“ ziehen.
2. Beim ersten Start blockiert macOS das Programm. Danach Systemeinstellungen → Datenschutz & Sicherheit → **Trotzdem öffnen**.
3. Die Frage nach Zugriff auf das lokale Netzwerk erlauben.

## Bedienung
- Vollbild: Strg+Alt+Enter. Die Leiste erscheint, wenn die Maus den oberen Rand berührt.
- Monitore: links in der Leiste auswählen, „+ Fenster“ öffnet einen weiteren.
- Dateien: Knopf „Dateien“, oder Dateien aus dem Explorer/Finder auf das Fenster ziehen.
- „Eintippen“ tippt den Text der Zwischenablage, z. B. für Passwortfelder.
- Wirken Cmd und Option am Mac vertauscht: Optionen → „Cmd und Option vertauschen“.

## Sicherheit
- Zum eigenen Windows-Server ist alles verschlüsselt (TLS 1.3); beide Seiten müssen das Passwort kennen.
- Der Server nimmt nur Verbindungen aus LAN und VPN an (Port 5980). Bitte trotzdem keinen Port im Router freigeben.
- Bild und Tastatur zu Macs laufen über Apples Bildschirmfreigabe. Dabei ist nur die Anmeldung geschützt, nicht der Bildinhalt; unterwegs deshalb nur über VPN verwenden.

## Für Entwickler
`server/` ist in Go, `app/` in Electron geschrieben.

    cd app && npm install && npm run dist:win

Neue Version veröffentlichen: auf `main` pushen. GitHub baut, testet und veröffentlicht automatisch und zählt die letzte Stelle der Versionsnummer hoch. Für einen größeren Sprung vorher `version` in `app/package.json` erhöhen. Änderungen nur am README lösen nichts aus.
