package main

import (
	"log"
	"sync"
)

// Mehrere Verbindungen können den Bildschirm ausgeblendet halten; sichtbar wird er mit der letzten.
type privacyHub struct {
	mu   sync.Mutex
	n    int
	stop func()
}

var privacy privacyHub

func (p *privacyHub) on() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.n == 0 {
		f, err := startPrivacy()
		if err != nil {
			return err
		}
		p.stop = f
	}
	p.n++
	return nil
}

// off mit lock: Die Verbindung ist weg, ohne dass jemand aufgeräumt hat. Dann stehen vielleicht noch
// vertrauliche Fenster offen, darum zuerst sperren.
func (p *privacyHub) off(lock bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.n--; p.n > 0 {
		return
	}
	if lock {
		log.Print("Verbindung beendet, während der Bildschirm ausgeblendet war: PC wird gesperrt")
		lockFirst()
	}
	p.stop()
	p.stop = nil
}
