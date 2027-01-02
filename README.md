# RemoteLink – Anleitung

Fernsteuerung für Windows-PCs und Macs im eigenen Netz oder über VPN. Kein Konto, kein Abo, keine Cloud.

## Windows installieren
1. Installer starten: `RemoteLink-Setup-…-x64.exe` für normale PCs (Intel/AMD), `…-arm64.exe` für PCs mit ARM-Prozessor (Snapdragon). Windows warnt eventuell vor einem unbekannten Herausgeber, weil das Programm keine gekaufte Signatur hat: „Weitere Informationen“ → „Trotzdem ausführen“.
2. Alternative ohne Installation: ZIP entpacken und `RemoteLink.exe` starten.

## Updates
RemoteLink sucht beim Start und alle 12 Stunden auf GitHub nach einer neuen Version. Unter Einstellungen → Updates wählst du: automatisch im Hintergrund installieren (nur wenn keine Verbindung offen ist und du RemoteLink nicht benutzt), nur Bescheid geben oder nicht suchen. Die portable Version öffnet stattdessen die Download-Seite. Am Mac geht das ab 1.6.1, wenn RemoteLink im Ordner „Programme“ liegt.

Der Server unter „Dieser PC“ zieht nach einem App-Update selbst nach, ohne Windows-Rückfrage: Er lädt seine neue Fassung direkt von GitHub, prüft sie und holt bei Problemen die alte zurück. Während jemand verbunden ist, wartet er. Server bis Version 1.2 brauchen dafür einmalig noch den Knopf „Aktualisieren“.

Andere PCs aktualisierst du von deinem Gerät aus: Läuft dort eine ältere Version, steht in der Übersicht beim PC der Knopf „Aktualisieren“, bei mehreren auch „Alle PCs aktualisieren“. Dafür muss das Passwort gespeichert sein und dort mindestens Version 1.12 laufen. Der PC lädt und prüft das Update selbst; ist gerade jemand mit ihm verbunden, lehnt er ab. Die App dort zieht nach, sobald sie niemand benutzt.

Mit „Auch Beta-Versionen“ (Einstellungen → Updates, ab 1.13) findet der Knopf auch Vorabversionen. Das gilt dann auch für PCs, die du von diesem Gerät aus aktualisierst. Ausgeschaltet bleibt die installierte Fassung, bis eine neuere normale erscheint.

## Einen Windows-PC freigeben
1. Auf diesem PC RemoteLink öffnen → **Dieser PC**.
2. Passwort festlegen (mindestens 14 Zeichen, RemoteLink schlägt auf Wunsch eines vor) → **Freigabe einschalten** → Windows-Rückfrage bestätigen.
3. Der Server startet ab jetzt mit Windows, auch vor der Anmeldung.

### Ohne Passwort, nach Rückfrage
Unter „Dieser PC“ → „Erlaubnisse“ **Fernsteuern ohne Passwort nach Rückfrage** einschalten. Beim Verbinden dann „Ohne Passwort anfragen“ wählen. Auf dem anderen PC erscheint ein Fenster mit einer Zahl; steht auf beiden Seiten dieselbe, dort „Ja“ klicken. Die Erlaubnis gilt nur für diese Sitzung: Sie endet zehn Minuten nach dem Trennen, spätestens nach zwölf Stunden. Beim Mini-Server gibt es das nicht.

### Einladungslink
Unter „Dieser PC“ → „Jemanden einladen“ → **Einladungslink kopieren** und Windows-Rückfrage bestätigen. In der Zwischenablage liegt dann ein fertiger Text mit dem Link. Wer ihn öffnet (oder unter „Verbindungen“ → **Einladung annehmen** einfügt), steuert diesen PC ohne Passwort, auf Wunsch nur zum Zusehen.
- Der Link gilt für ein einziges Gerät: Wer ihn zuerst öffnet, bekommt Zugriff. Danach endet die Erlaubnis nach 10 Minuten ohne Verbindung, spätestens nach 12 Stunden.
- „Alle zurückziehen“ macht offene Links ungültig und trennt Verbindungen, die darüber laufen.
- Es ist kein Server dazwischen, deshalb klappt es nur im gleichen Netz oder über VPN.
- Manche Mail- und Nachrichtenprogramme machen `remotelink://` nicht anklickbar. Dann den ganzen Text einfügen.

### Anfragen in beide Richtungen
Bei Windows-PCs unter „Im Netzwerk gefunden“:
- **Steuern anfragen**: Du möchtest den anderen PC steuern, dort muss jemand zustimmen.
- **Um Hilfe bitten**: Der andere soll deinen PC steuern. Zuerst stimmt man dort zu, dann erscheint bei dir die Rückfrage mit der Zahl. Auf beiden PCs braucht es den normalen Server (nicht Mini) ab 1.6 und „Fernsteuern ohne Passwort nach Rückfrage“.

### Wer ist verbunden? Beenden und einschränken
Ab 1.15 (nicht beim Mini-Server) zeigt der gesteuerte PC, wer verbunden ist: oben im Hauptfenster, am Symbol im Infobereich und bei Sitzungen ohne Passwort immer in einem kleinen Fenster. Bei Anmeldung mit dem Passwort erscheint das Fenster erst bei Chat oder Anruf. Wer es immer sehen will, schaltet es unter „Dieser PC“ → „Erlaubnisse“ ein.
- **Trennen** beendet die Sitzung. Eine Einladung oder Erlaubnis ohne Passwort gilt danach nicht mehr. Wer das Passwort hat, kann sich wieder verbinden.
- **10 min sperren** lässt das Gerät so lange nicht herein, auch nicht mit dem Passwort. Aufheben geht im Hauptfenster.
- **Strg + Alt + Umschalt + Ende** trennt am PC jederzeit alle, auch wenn die App nicht läuft. Ausnahme: Solange der Bildschirm dort ausgeblendet ist, sind Maus und Tastatur gesperrt; dann hilft Strg+Alt+Entf.
- **Darf bedienen, Dateien, Zwischenablage** lassen sich während der Sitzung einzeln abschalten. Wieder erlauben kann nur jemand direkt am PC. Wer bedienen darf, kann Dateien natürlich auch auf anderem Weg verschicken, etwa über den Browser dort.

### Neue IP-Adresse
Bekommt ein gespeicherter Windows-PC eine andere Adresse (z. B. Kabel statt WLAN), findet RemoteLink ihn im Netz wieder und trägt die neue Adresse selbst ein. Das geht nur, wenn er sich mit dem gespeicherten Passwort ausweist. Über VPN funktioniert die Suche meist nicht.

### Bildschirm am anderen PC ausblenden
In der Leiste einer Sitzung **Dort ausblenden** wählen. Vor Ort ist dann alles schwarz, Maus und Tastatur sind dort gesperrt, du siehst weiter das normale Bild. Strg+Alt+Entf funktioniert vor Ort weiterhin, das lässt Windows nicht sperren; Touchscreens werden ebenfalls nicht gesperrt.
- Endet die Verbindung, solange ausgeblendet ist, wird der PC gesperrt, damit niemand offene Fenster sieht. Wer das nicht will, blendet vorher wieder ein.
- Der PC braucht Windows 10 (Version 2004) oder neuer. Mit dem Mini-Server und bei Macs geht es nicht.

## Mini-Server für alte PCs (ab Windows 7, auch 32 Bit)
Die App selbst braucht Windows 10 oder neuer. Für ältere PCs gibt es `RemoteLink-Mini-Server-…-Windows7.exe`: eine einzelne kleine Datei, mit der sich der PC fernsteuern **lässt**.
1. Datei auf dem alten PC starten und die Windows-Rückfrage bestätigen.
2. Passwort zweimal eingeben → **Freigabe einschalten**. Das Fenster zeigt danach die Adresse des PCs.
3. In RemoteLink auf deinem PC wie jeden anderen Windows-PC verbinden.

Bild, Maus, Tastatur, Ton, Zwischenablage und Dateiübertragung funktionieren wie beim normalen Server. Er arbeitet mit niedriger Priorität und weniger Bildern pro Sekunde, damit andere Programme Vorrang haben. Der Mini-Server sieht zweimal am Tag nach, ob es eine neue Version gibt, und baut sie ein, sobald niemand verbunden ist; dafür braucht der PC Internet. Auch eine neuere App stößt das beim Fernsteuern an. Versionen bis 1.8 können das noch nicht: einmal die neue Datei starten → **Aktualisieren**. Das geht auch später noch, wenn der PC kein Internet hat. Entfernen geht im selben Fenster.

### Ohne Fenster einrichten
Ab Version 1.17, zum Beispiel aus der Ferne über psexec. Es erscheint nie ein Fenster und keine Rückfrage, der Aufruf braucht deshalb schon Administratorrechte. Ältere Fassungen öffnen mit diesen Parametern das normale Fenster.

| Aufruf | Wirkung |
| --- | --- |
| `/silent /passwordfile=C:\pw.txt` | einrichten; das Passwort steht als einzige Zeile in der Datei |
| `/silent "/password=vier Wörter …"` | einrichten; das Passwort ist dabei kurz in der Prozessliste zu sehen |
| `/silent` | vorhandenen Server aktualisieren, Passwort und Einstellungen bleiben |
| `/silent /uninstall` | Server entfernen |

- Die Passwortdatei wird nach dem Lesen gelöscht, auch wenn die Einrichtung danach scheitert. Bei Umlauten als UTF-8 speichern.
- `/port=5980` legt den Port fest. Ohne Angabe bleibt der bisherige.
- `/result=C:\ergebnis.txt` schreibt `ok` oder den Fehlertext in eine Datei (UTF-8). Der Exitcode ist 0, bei einem Fehler 1.
- Pfade immer vollständig angeben, sie gelten auf dem alten PC.

```bat
psexec \\MUSIK-PC -s -c RemoteLink-Mini-Server-1.17.0-Windows7.exe /silent /passwordfile=C:\pw.txt /result=C:\ergebnis.txt
```

Windows 7 bekommt keine Sicherheitsupdates mehr. Solche PCs nur im eigenen Netz betreiben und nie direkt aus dem Internet erreichbar machen.

## Einen Mac freigeben
Systemeinstellungen → Allgemein → Teilen:
- **Bildschirmfreigabe** einschalten, unter (i) deinen Benutzer erlauben.
- **Entfernte Anmeldung** einschalten (für Dateien, Zwischenablage und Monitorliste).

Für Video und Ton zusätzlich Datenschutz & Sicherheit → Bildschirm- & Systemaudioaufnahme → RemoteLink. Bis 1.18.3 vergaß macOS diese Erlaubnis bei jedem Update. Steht der Schalter auf „ein“ und die Frage kommt trotzdem, den Eintrag mit „–“ entfernen, mit „+“ neu hinzufügen und RemoteLink neu starten.

Freigabe und Anmeldung zeigt RemoteLink am Mac auch unter „Dieser Mac“ an und öffnet von dort die richtige Seite (ab 1.18.4).

Am anderen Gerät die Verbindung mit der Art „Mac“ anlegen, nicht „Windows-PC“. In RemoteLink den Kurznamen des Benutzers verwenden, also den Namen des Benutzerordners.

## RemoteLink auf dem Mac verwenden
1. ZIP öffnen (`arm64` für Macs mit M-Chip, `x64` für Intel) und das Programm in „Programme“ ziehen.
2. Beim ersten Start blockiert macOS das Programm. Danach Systemeinstellungen → Datenschutz & Sicherheit → **Trotzdem öffnen**.
3. Die Frage nach Zugriff auf das lokale Netzwerk erlauben.

## Bildschirm auf einem Fernseher zeigen
Für Fernseher, die in Home Assistant von „Restaurant Signage“ gesteuert werden (z. B. UniFi Display Cast). Die Integration muss RemoteLink unterstützen.

1. In den Einstellungen von Restaurant Signage unter „RemoteLink“ einen Schlüssel erzeugen.
2. In RemoteLink → **Fernseher** die Adresse von Home Assistant und den Schlüssel eintragen.
3. Beim gewünschten Fernseher auf **Zeigen** klicken. Dieser PC muss dafür unter „Dieser PC“ freigegeben sein.

- Einen anderen PC zeigen: mit ihm verbinden, dann Optionen → „Auf Fernseher zeigen“. Auch der Mini-Server kann das.
- Das Bild läuft direkt vom PC zum Fernseher, nicht über Home Assistant. Der Fernseher muss den PC auf Port 5980 (TCP) erreichen; bei getrennten Netzen braucht der Router dafür eine Regel.
- Startet Home Assistant die Anzeige selbst, fragt der PC vorher nach. Das muss unter „Dieser PC“ mit „Fernseher dürfen anfragen“ eingeschaltet sein. Beim Mini-Server gibt es diese Möglichkeit nicht.
- Bild und Ton kommen als H.264-Video. Ton, Auflösung, Bilder pro Sekunde und Qualität stellst du unter **Fernseher** ein.
- „PC so lange auf 16:9 umstellen“ füllt den Fernseher auch von einem Ultrawide-Monitor ganz aus. Endet die Übertragung, gilt wieder die alte Auflösung.
- **Google Cast:** Chromecast, Google TV und Fernseher mit eingebautem Google Cast erscheinen von selbst in der Liste, auch ohne Home Assistant. Bild und Ton gehen verschlüsselt und mit knapp einer halben Sekunde Verzögerung direkt zum Gerät (höchstens 1080p mit 30 Bildern pro Sekunde). RemoteLink muss dabei weiterlaufen, auch im Infobereich. Steht das Gerät in einem anderen Netzbereich, trägst du seine IP-Adresse von Hand ein.
- **Miracast / Samsung Smart View:** Über „Fernseher fehlt in der Liste?“ öffnest du die eingebaute Windows-Funktion. Der PC braucht dafür WLAN.
- **Link kopieren:** öffnet die Übertragung in einem beliebigen Browser im Netz, auch ohne Home Assistant. Der Link gilt 15 Minuten und nur für das erste Gerät, das ihn öffnet.
- **Ton auf Sonos:** unter „Ton“ einen Lautsprecher wählen. Lautsprecher im gleichen Netz findet RemoteLink selbst, dazu kommen die aus Home Assistant. Eine Gruppe erscheint als ein Eintrag. Danach läuft weiter, was vorher lief; Musik, die über Spotify Connect oder AirPlay kam, lässt sich nicht fortsetzen. RemoteLink muss dafür bis zum Ende laufen, auch im Infobereich. In der Sonos-App muss unter „Datenschutz & Sicherheit“ UPnP eingeschaltet sein (ist es ab Werk). Der PC ist dabei stumm. Der Ton geht unkomprimiert an den Lautsprecher (rund 1,5 Mbit/s) und kommt dort etwa eine halbe Sekunde später; läuft er über Home Assistant, sind es mehrere Sekunden.
- Unter dem Fernseher steht, wie viele Bilder pro Sekunde PC und Fernseher schaffen. Kommt einer dauerhaft nicht mit, wird das Bild automatisch auf 720p und dann 540p verkleinert.
- Einfache Einzelbilder ohne Ton gibt es beim Mini-Server, bei „Alle Monitore“, bei gesperrtem PC und wenn dort niemand angemeldet oder RemoteLink nicht installiert ist (portable Version: nur solange sie läuft).

### AirPlay (Versuch)
Fernseher mit AirPlay 2, z. B. Samsung ab 2018, erscheinen von selbst in der Liste. Beim ersten Mal zeigt der Fernseher eine PIN, die du in RemoteLink einträgst. Bild und Ton gehen verschlüsselt direkt von der App an den Fernseher. Das Protokoll ist selbst gebaut und noch nicht mit vielen Geräten erprobt; Geräte, die Apples Kopierschutz FairPlay verlangen, gehen nicht. Klappt es nicht, hilft „AirPlay-Protokoll kopieren“ unter „Fernseher fehlt in der Liste?“.

## Infobereich und Funktionen
- RemoteLink läuft nach dem Schließen im Infobereich weiter. Ein Klick auf das Symbol öffnet ein kleines Fenster, um schnell auf einen Fernseher zu zeigen; mit der rechten Maustaste beenden. Beides und der Start beim Anmelden lassen sich in den Einstellungen ändern.
- Im Setup und unter Einstellungen → Funktionen wählst du, was RemoteLink anzeigt: Freigabe, Dateien, Fernseher, Sonos, Infobereich.

## Bedienung
- Vollbild: Strg+Alt+Enter. Die Leiste erscheint, wenn die Maus kurz am linken Rand bleibt (oder am oberen, wenn sie oben sitzt).
- Windows vom Mac aus: Die Tastatur wirkt wie eine PC-Tastatur, die direkt am Windows-PC steckt: Strg, Alt, AltGr, Windows-Taste, Entf und F-Tasten gehen 1:1 durch, welches Zeichen entsteht, bestimmt das dort eingestellte Layout. Auf einer Mac-Tastatur ist Cmd die Windows-Taste und Option Alt. Wer lieber mit Cmd+C kopiert, stellt unter „Optionen“ auf „Mac-Tastatur“ um. Sind Strg und Cmd in den Systemeinstellungen des Mac getauscht, erkennt RemoteLink das und tauscht sie zurück; von Hand geht es mit „Strg und Windows-Taste tauschen“. Kürzel, die macOS selbst abfängt (Cmd+Tab, Cmd+Leertaste, Strg+Pfeile), gibt es unter „Tasten“.
- Ton: Unter „Ton“ hörst du das andere Gerät hier mit, bei Windows wahlweise nur hier (dort stumm). Die Einstellung wird je Verbindung gemerkt. Windows braucht dafür den Server ab 1.9; bei Macs läuft er wie das Video über SSH und RemoteLink ab 1.9.
- Maus: Zusatztasten (Zurück, Vor) und das waagrechte Rad werden durchgereicht, auch wenn der Maustreiber am Mac daraus eine Wischgeste oder Cmd+[ macht. Kommt etwas nicht an, zeigt „Tasten“ → „Maus und Tasten prüfen …“, was der Mac davon meldet.
- Bewegte Bilder: Bereiche, die sich laufend ändern (Videos, Scrollen, Fenster ziehen), kommen als Video mit bis zu 60 Bildern pro Sekunde; der Rest bleibt scharf und wird verlustfrei nachgezogen, sobald er steht. Den Codec handeln beide Seiten aus: H.265, wenn beide es in Hardware können, sonst H.264. Einstellbar unter „Bild“.
- Mac als Video: Dafür RemoteLink (ab 1.9) auch auf dem Mac installieren, bei der Verbindung SSH einschalten und am Mac einmal die Bildschirmaufnahme erlauben. Maus und Tastatur laufen weiter über Apples Bildschirmfreigabe. Ohne das bleibt es beim gewöhnlichen VNC-Bild.
- Monitore: links in der Leiste auswählen, „+ Fenster“ öffnet einen weiteren.
- Dateien: Knopf „Dateien“, oder Dateien aus dem Explorer/Finder auf das Fenster ziehen.
- „Eintippen“ tippt den Text der Zwischenablage, z. B. für Passwortfelder.
- Wirken Cmd und Option am Mac vertauscht: Optionen → „Cmd und Option vertauschen“.

### Gemeinsam: Chat, Sprechen, Zeigen
Der Knopf **Gemeinsam** (Windows-Server ab 1.15) ist auch da, wenn du nur zusiehst. Am anderen PC muss RemoteLink installiert und jemand angemeldet sein.
- **Chat**: Der Verlauf wird nirgends gespeichert und ist nach der Sitzung weg.
- **Sprechen**: Auf der anderen Seite muss jemand annehmen, vorher ist kein Mikrofon offen. Der Ton läuft verschlüsselt direkt zwischen den beiden Geräten. Hörst du zugleich den Ton des PCs mit, wird er leiser, während du sprichst; sonst kämst du als Echo zurück. Ohne Mikrofon kannst du zuhören.
- **Mit der Maus zeigen** und **Auf dem Bildschirm zeichnen**: erscheint dort über allen Fenstern, ohne die Maus zu bewegen. Striche verblassen nach sechs Sekunden, mit „Stehen lassen“ bleiben sie. Esc beendet. Über Spielen im exklusiven Vollbild ist nichts zu sehen, im randlosen Fenster schon.

- **Kamera** (ab 1.16): im laufenden Gespräch einschalten. Jede Seite entscheidet für sich, ob sie ihre Webcam zeigt.

### Gemeinsam aufnehmen
Ab 1.16 auf beiden Seiten: „Gemeinsam“ → **Gemeinsam aufnehmen**, am gesteuerten PC **Aufnehmen** im Sitzungsfenster. Die andere Seite muss zustimmen und kann dabei einzelne Dinge abwählen.
- **Jedes Gerät nimmt sich selbst auf**, in voller Qualität und unabhängig von der Leitung. Beide beginnen gleichzeitig. Bei Spielen mit geteiltem Bild reicht ein Bildschirm, das Mikrofon der anderen Seite kommt trotzdem mit.
- **Dateien**: je Gerät eine MOV-Datei mit Bild, Spielton und Mikrofon auf getrennten Spuren, die Webcam als eigene Datei. Die Dateien beginnen alle beim gleichen Zeitpunkt, im Schnittprogramm also einfach an den Anfang legen. Sie liegen im Ordner „Videos“ → „RemoteLink“.
- **Danach** bringt RemoteLink auf Wunsch alles auf eines der Geräte. Lass die Sitzung so lange offen. Die eigene Aufnahme bleibt immer auch auf dem Gerät, auf dem sie entstand.
- **Töne aus RemoteLink** sind nicht im Spielton, also weder eure Stimmen noch der mitgehörte Ton des anderen PCs. Spielst du über das Sitzungsfenster mit, nimm deshalb den anderen PC auf. Andere Sprachprogramme wie Discord sind mit drauf.
- **Hinweis am Monitor**: Uhr und Beenden-Knopf stehen oben rechts und sind in der Aufnahme nicht zu sehen (Windows ab 10 Version 2004 und Mac). Auf älterem Windows erscheint kein Hinweis, beenden geht dort über die Sitzung oder das Symbol im Infobereich.
- **Platz**: rund 22 GB je Stunde bei 1080p und 60 Bildern. Unter 3 GB freiem Platz endet die Aufnahme von selbst.
- Bricht die Verbindung ab, nehmen beide weiter auf, höchstens zehn Minuten lang. Stürzt ein PC ab, stellt RemoteLink die Datei beim nächsten Start fertig.

### Anderen PC neu starten oder herunterfahren
„Optionen“ → **PC herunterfahren** (App und Server ab 1.18.5) schaltet den anderen PC nach einer Rückfrage aus. Nicht gespeicherte Arbeit geht verloren. Von hier aus wieder einschalten geht nur mit Wake-on-LAN.

„Optionen“ → **PC neu starten**. RemoteLink verbindet sich danach von selbst wieder, auch bei einer Sitzung ohne Passwort. **Im abgesicherten Modus** startet der PC einmal abgesichert mit Netzwerk, der Start danach ist wieder normal. Ist BitLocker aktiv, lehnt RemoteLink das ab, weil Windows sonst nach dem Wiederherstellungsschlüssel fragen könnte und niemand mehr von außen hineinkäme. Über WLAN oder ein VPN-Programm auf diesem PC ist er abgesichert vielleicht nicht erreichbar; dann hilft ein Neustart vor Ort.

## Bildprofile, Spielemodus und Controller
- Profile fassen Bildqualität, Codec und Spielemodus zusammen. Vorgegeben sind „Spielen (LAN)“, „Volle Leistung (LAN)“, „Ausgewogen (WLAN)“ und „Sparsam (VPN)“; ändern und neue anlegen kannst du unter Einstellungen → Bildprofile. Dort legst du auch den Standard fest. Jede Verbindung kann ein anderes Profil verwenden, und unter „Bild“ wechselst du es während der Sitzung oder änderst einzelne Werte nur für diesen PC.
- Der Spielemodus (Windows-Server ab 1.12) schickt den ganzen Bildschirm ständig als Video. Auflösung, Bilder pro Sekunde, Codec und Datenrate sind einstellbar. Im Normalfall bleibt das Bild dabei auf der Grafikkarte und wird von ihrem Encoder verarbeitet (NVIDIA NVENC, AMD, Intel Quick Sync). Mehr Bilder, als der Monitor dort anzeigt, sind nicht möglich. Kommt nach einigen Sekunden kein Bild zustande, schaltet RemoteLink selbst auf das normale Bild zurück und nennt den Grund; am Windows-PC steht Näheres in `C:\ProgramData\RemoteLink\server.log`.
- „Bild → Messwerte einblenden“ zeigt laufend, wie lange jeder Schritt dauert und was bremst. „Kopieren“ legt alles als Text in die Zwischenablage.
- „Bild → Eingabe messen“ (Server ab 1.14) zeigt dort kurz ein kleines Messfenster, klickt 24-mal darauf und stoppt jeweils, bis der Farbwechsel hier gezeichnet ist. Angezeigt wird die ganze Zeit vom Klick bis zum Bild und wie viel davon auf den Hinweg, auf Windows dort und auf das Bild zurück entfällt. Nicht dabei sind deine Maus, dein Monitor und die Rechenzeit des Spiels. Vor einem Vollbildspiel oder auf dem Sperrbildschirm geht die Messung nicht.
- „Bild → Analyse“ probiert alle Arten durch: H.265 und H.264 in mehreren Auflösungen und Datenraten, über Grafikkarte und Prozessor, dazu unkomprimiert. Die beste stellt sie für diesen PC gleich ein und misst damit die Eingabe; „Zurück zur vorherigen“ macht das rückgängig. Zuerst zählen volle Auflösung und Bildrate, dann wenig Verzögerung, dann die Datenrate.
- Die Datenrate geht bis 2000 Mbit/s (ab 1.14). „Unkomprimiert“ gibt es mit vollen Farben oder mit halber Farbauflösung. Es ist verlustfrei beziehungsweise fast verlustfrei, aber nicht immer schneller: Ein Bild mit 2560×1440 hat 15 MB und braucht allein auf einer 10-Gbit-Leitung etwa 12 ms. Braucht es mehr als 80 % der langsameren Netzwerkkarte, warnt RemoteLink. Die Geschwindigkeit von WLAN kennt es am Mac nicht; dort hilft die Analyse.
- Versteckt ein Spiel den Mauszeiger, wird die Maus gefangen. Bewegungen gehen dann so oft hinüber, wie die Maus meldet, bis 500-mal je Sekunde. Freigeben und wieder fangen: Strg+Alt+M.
- „Auflösung dort an diesen Bildschirm anpassen“ (Menü „Bild“ oder im Profil, Windows-Server ab 1.13) stellt den anderen PC vorübergehend auf das Seitenverhältnis deines Bildschirms um. Sein Monitor zeigt so lange Balken. Gewählt wird die größte passende Auflösung, die Windows dort anbietet; gibt es keine, versucht RemoteLink eine eigene, was nicht jeder Grafiktreiber erlaubt. Dann legst du sie einmal in der Grafiksoftware an (z. B. NVIDIA-Systemsteuerung → Auflösung ändern → Anpassen). Nach dem Trennen gilt wieder die alte.
- NVIDIA-Karten (Windows-Server ab 1.18.1): Auf dem ruhigen Desktop taktet die Karte herunter, dann dauert ein Bild ein Vielfaches. Der Server legt darum im NVIDIA-Treiber ein Profil „RemoteLink“ an, das nur für ihn selbst „Maximale Leistung bevorzugen“ einstellt. Ein vorhandenes eigenes Profil bleibt unverändert; beim Entfernen des Servers verschwindet es wieder.
- Spielemodus: Der andere PC holt die Bilder im Takt des Bildschirms hier, damit keines doppelt gezeigt wird oder ausfällt (App und Server ab 1.18.4). Am ruhigsten laufen Bewegungen, wenn der Monitor dort ein Vielfaches an Hz hat, zum Beispiel 150 zu 75. Der virtuelle Monitor macht das von selbst.
- Spielemodus: Eine eingestellte Datenrate gilt als Höchstwert. Kommt das Gerät hier oder die Leitung nicht nach, senkt RemoteLink sie von selbst und versucht es später wieder; die Messwerte sagen, wenn das so ist.
- Die Symbolleiste der Sitzung sitzt links. Im Vollbild verschwindet sie und kommt wieder, sobald die Maus kurz am linken Rand bleibt. Wer sie lieber oben hat: „Optionen → Leiste am linken Rand“ ausschalten.
- Virtueller Monitor (Windows-Server ab 1.14): Ist am anderen PC der Monitor aus oder abgesteckt, liefert Windows nur eine kleine Auflösung oder gar kein Bild. „Bild → Virtueller Monitor“ richtet einmalig einen Treiber ein („Virtual Display Driver“, quelloffen, signiert von der SignPath Foundation). Der andere PC lädt ihn direkt von GitHub und prüft ihn. Danach springt der virtuelle Monitor beim Verbinden von selbst ein, wenn dort keiner an ist, mit der Auflösung und Bildrate deines Bildschirms, und verschwindet kurz nach dem Trennen wieder. Von Hand eingeschaltet, sind die echten Monitore so lange aus. Entfernt wird der Treiber zusammen mit dem Server.
- Controller (DualSense, Xbox und andere mit üblicher Belegung) erscheinen dort im Spielemodus als Xbox-360-Controller, mit Vibration. Windows braucht dafür den freien Treiber ViGEmBus; RemoteLink fragt beim ersten Mal, ob der andere PC ihn installieren soll.

## Sicherheit
- Zum eigenen Windows-Server ist alles verschlüsselt (TLS 1.3); beide Seiten müssen das Passwort kennen.
- Jeder PC hat einen festen Schlüssel. Die App merkt ihn sich beim ersten Verbinden (ab Server 1.10). Weist sich ein PC später anders aus, warnt sie, bevor irgendetwas vom Passwort hinausgeht. Nach einer Neueinrichtung ist das normal: „Trotzdem vertrauen“.
- Neue Passwörter brauchen mindestens 14 Zeichen. Ältere kurze gelten weiter. Beim Fernsteuern erinnert die App daran und kann das Passwort des anderen PCs gleich ändern (⋯ → „Passwort dieses PCs ändern“).
- Auf Wunsch (Dieser PC → Erlaubnisse → „Anmeldungen melden und aufschreiben“) erscheint am PC eine Meldung, wenn sich jemand verbindet. Dazu gibt es eine Liste der letzten Anmeldungen, und die Sperre nach falschen Passwörtern wird immer länger. Beim Mini-Server gibt es das nicht.
- Updates sind unterschrieben (Ed25519). App und Server bauen ab 1.11 nur ein, was mit dem Schlüssel dieses Projekts unterschrieben ist.
- Der Server nimmt nur Verbindungen aus LAN und VPN an (Port 5980). Bitte trotzdem keinen Port im Router freigeben.
- Fernseher bekommen einen zufälligen Link, der nur zum Zusehen dient, ungenutzt nach 2 Minuten verfällt und nur auf dem ersten Gerät funktioniert, das ihn öffnet. Das Bild zum Fernseher ist im eigenen Netz nicht verschlüsselt.
- Zu Macs laufen Bild, Tastatur und Dateien durch SSH und sind damit verschlüsselt. Dafür muss am Mac „Entfernte Anmeldung“ eingeschaltet sein. Klappt das nicht, fragt die App, statt still unverschlüsselt zu verbinden. Ohne SSH schützt Apples Bildschirmfreigabe nur die Anmeldung, nicht den Bildinhalt.

## Für Entwickler
`server/` ist in Go, `app/` in Electron geschrieben.

    cd app && npm install && npm run dist:win

Die Seite für Fernseher liegt in `server/cast/`; nach Änderungen an `cast.mjs` `node build/castpage.js` ausführen.

Neue Version veröffentlichen: auf `main` pushen. GitHub baut, testet und veröffentlicht automatisch und zählt die letzte Stelle der Versionsnummer hoch. Für einen größeren Sprung vorher `version` in `app/package.json` erhöhen. Änderungen nur am README lösen nichts aus.

Hat GitHub gerade keinen freien Mac, baut `app/build/mac-bauen.command` den Mac-Teil auf dem eigenen Mac und GitHub gleichzeitig den Windows-Teil. Windows-Teil und Unterschrift macht weiterhin GitHub. Einmal im Terminal einrichten, danach genügt ein Doppelklick auf „RemoteLink veröffentlichen“ am Schreibtisch:

```bash
f=~/Desktop/"RemoteLink veröffentlichen.command"; curl -fsSL https://raw.githubusercontent.com/Taumi007/RemoteLink/main/app/build/mac-bauen.command -o "$f" && chmod +x "$f" && open "$f"
```
