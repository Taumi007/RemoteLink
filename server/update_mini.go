package main

// Der Mini-Server hat keine App neben sich, die ihn nachzieht. Er sieht darum selbst nach, zweimal am
// Tag und wenn eine neuere App es beim Fernsteuern anstößt. Eingebaut wird erst, wenn niemand verbunden ist.

import (
	"errors"
	"log"
	"strings"
	"time"
)

func miniName(v string) string { return "RemoteLink-Mini-Server-" + v + "-Windows7.exe" }

// miniVersion liest aus der Prüfsummenliste der neuesten Veröffentlichung, welche Fassung es gibt.
func miniVersion(list string) string {
	for _, l := range strings.Split(list, "\n") {
		f := strings.Fields(l)
		if len(f) != 2 {
			continue
		}
		n := strings.TrimPrefix(f[1], "*")
		v := strings.TrimSuffix(strings.TrimPrefix(n, "RemoteLink-Mini-Server-"), "-Windows7.exe")
		if versionRe.MatchString(v) && n == miniName(v) {
			return v
		}
	}
	return ""
}

// latestVersion fragt GitHub nach der neuesten unterschriebenen Veröffentlichung.
func latestVersion() (string, error) {
	b, err := fetch(strings.Replace(releaseURL, "/releases/download/", "/releases/latest/download/", 1)+signedFile, 64<<10)
	if err != nil {
		return "", err
	}
	v, list, err := signedList(b)
	if err != nil {
		return "", err
	}
	if v == "" || miniVersion(list) != v {
		return "", errors.New("Die Liste der Versionen ist unvollständig.")
	}
	return v, nil
}

// remoteUpdate: Jemand mit dem Passwort stößt das Update von einem anderen Gerät aus an. Er bestimmt nur,
// wann gesucht wird; was eingebaut wird, entscheidet allein die Unterschrift.
func (s *Server) remoteUpdate(c *frameConn) error {
	c.SetDeadline(time.Now().Add(5 * time.Minute))
	fail := func(err error) error {
		log.Printf("Update von außen: %v", err)
		c.writeJSON(map[string]any{"ok": false, "error": err.Error()})
		return nil
	}
	v, err := latestVersion()
	if err != nil {
		return fail(err)
	}
	if s.active.Load() > 1 {
		return fail(errors.New("Mit dem PC ist gerade jemand verbunden. Bitte später noch einmal."))
	}
	launchApp("--aktualisieren") // die App dort zieht selbst nach, falls sie installiert ist
	if !newer(v, version) {
		return c.writeJSON(map[string]any{"ok": true, "state": "current", "version": v})
	}
	log.Printf("Update auf %s von außen angestoßen", v)
	if mini {
		s.next.Store(v)
	} else if err := selfUpdate(v); err != nil {
		return fail(err)
	}
	return c.writeJSON(map[string]any{"ok": true, "state": "started", "version": v})
}

func (s *Server) checkMini() error {
	if !mini || !isService() {
		return nil
	}
	v, err := latestVersion()
	if err != nil {
		return err
	}
	if newer(v, version) {
		log.Printf("Neue Version %s wird eingebaut, sobald niemand verbunden ist", v)
		s.next.Store(v)
	}
	return nil
}

func (s *Server) updateMini() {
	if !mini || !isService() {
		return
	}
	due, quiet := time.Now().Add(3*time.Minute), 0
	for range time.Tick(5 * time.Second) {
		if time.Now().After(due) {
			due = time.Now().Add(12 * time.Hour)
			if err := s.checkMini(); err != nil {
				log.Printf("Update: %v", err)
				due = time.Now().Add(time.Hour)
			}
		}
		if s.active.Load() > 0 {
			quiet = 0
			continue
		}
		if v, _ := s.next.Load().(string); v != "" {
			if quiet++; quiet < 4 { // nicht mitten in ein kurzes Neuverbinden hinein
				continue
			}
			s.next.Store("")
			if err := selfUpdate(v); err != nil {
				log.Printf("Update: %v", err)
			}
		}
	}
}
