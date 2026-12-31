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

func (s *Server) checkMini() error {
	if !mini || !isService() {
		return nil
	}
	b, err := fetch(strings.Replace(releaseURL, "/releases/download/", "/releases/latest/download/", 1)+signedFile, 64<<10)
	if err != nil {
		return err
	}
	v, list, err := signedList(b)
	if err != nil {
		return err
	}
	if miniVersion(list) != v || v == "" {
		return errors.New("Die Liste der Versionen ist unvollständig.")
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
