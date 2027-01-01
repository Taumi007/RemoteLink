//go:build !mini

package main

// Auflösung vorübergehend umstellen: an den Bildschirm des Betrachters oder auf 16:9 für einen Fernseher.
// Windows merkt sich die Umstellung nicht. Sie endet mit der Verbindung, nach einem Neustart sowieso.

import (
	"errors"
	"log"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type dispMode struct{ W, H, Hz int }

const ratioTol = 0.03 // 3440×1440 und 2560×1080 gelten beide als 21:9

func sameRatio(w, h, a, b int) bool {
	if w <= 0 || h <= 0 || a <= 0 || b <= 0 {
		return false
	}
	return math.Abs(float64(w)*float64(b)/(float64(h)*float64(a))-1) <= ratioTol
}

// chooseMode sucht die passende Auflösung: genau die gewünschte, sonst die größte mit dem richtigen
// Seitenverhältnis, die in die jetzige passt, sonst die kleinste größere.
func chooseMode(ms []dispMode, cur dispMode, w, h int) (dispMode, bool) {
	rank := func(m dispMode) int {
		switch {
		case m.W == w && m.H == h:
			return 3
		case m.W <= cur.W && m.H <= cur.H:
			return 2
		}
		return 1
	}
	var best dispMode
	for _, m := range ms {
		if !sameRatio(m.W, m.H, w, h) || m.H < 500 {
			continue
		}
		a, b := rank(m), rank(best)
		better := best.W == 0 || a > b
		if best.W != 0 && a == b {
			x, y := m.W*m.H, best.W*best.H
			if x == y { // gleiche Größe: Bildwiederholrate von jetzt, sonst die höchste
				better = best.Hz != cur.Hz && (m.Hz == cur.Hz || m.Hz > best.Hz)
			} else {
				better = (x > y) == (a != 1)
			}
		}
		if better {
			best = m
		}
	}
	return best, best.W != 0
}

// customMode: Steht nichts Passendes in der Liste, wird die jetzige Auflösung beschnitten.
func customMode(cur dispMode, w, h int) dispMode {
	m := dispMode{W: cur.W, H: int(math.Round(float64(cur.W)*float64(h)/float64(w)/8)) * 8, Hz: cur.Hz}
	if m.H > cur.H {
		m.H = cur.H
		m.W = int(math.Round(float64(cur.H)*float64(w)/float64(h)/8)) * 8
	}
	return m
}

type dispHold struct {
	old    dispMode
	w, h   int // gewünscht
	owners map[any]bool
	timer  *time.Timer
}

type dispHub struct {
	mu    sync.Mutex
	m     map[string]*dispHold
	grace time.Duration
}

var display = &dispHub{m: map[string]*dispHold{}, grace: 5 * time.Second}

func dispMark() string { return filepath.Join(dataDir(), "aufloesung.txt") }

func (d *dispHub) mark() {
	if len(d.m) > 0 {
		os.WriteFile(dispMark(), nil, 0o600)
	} else {
		os.Remove(dispMark())
	}
}

// restoreDisplay stellt nach einem Absturz den gewohnten Zustand her.
func restoreDisplay() {
	if _, err := os.Stat(dispMark()); err == nil {
		log.Print("Auflösung nach Absturz zurückgestellt")
		resetModes()
		os.Remove(dispMark())
	}
}

// hold stellt Monitor id auf das Seitenverhältnis w:h und liefert die neue Auflösung. Jeder Besitzer gibt ihn
// mit free wieder frei; der letzte stellt zurück. Der neueste Wunsch gewinnt.
func (d *dispHub) hold(owner any, id string, w, h int) (dispMode, error) {
	if w < 320 || h < 200 || w > 16384 || h > 16384 {
		return dispMode{}, errors.New("ungültige Größe")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	cur, err := currentMode(id)
	if err != nil {
		return dispMode{}, err
	}
	x := d.m[id]
	if x != nil && x.timer != nil {
		x.timer.Stop()
		x.timer = nil
	}
	if x != nil && x.w == w && x.h == h {
		x.owners[owner] = true
		return cur, nil
	}
	old := cur
	if x != nil {
		old = x.old
	}
	if x == nil && sameRatio(cur.W, cur.H, w, h) {
		return cur, nil // passt schon
	}
	if x != nil && sameRatio(old.W, old.H, w, h) {
		err = setMode(id, old)
	} else if m, ok := chooseMode(listModes(id), old, w, h); ok {
		err = setMode(id, m)
	} else {
		err = setCustom(id, customMode(old, w, h))
	}
	now, e := currentMode(id)
	if err == nil {
		err = e
	}
	if err == nil && !sameRatio(now.W, now.H, w, h) {
		err = errors.New("Windows hat die Auflösung nicht übernommen")
	}
	if err != nil {
		if now != cur && e == nil {
			setMode(id, cur)
		}
		if x != nil && len(x.owners) == 0 {
			d.drop(id)
		}
		log.Printf("Auflösung %s für %d×%d: %v", id, w, h, err)
		return cur, err
	}
	if x == nil {
		x = &dispHold{old: old, owners: map[any]bool{}}
		d.m[id] = x
	}
	x.w, x.h = w, h
	x.owners[owner] = true
	d.mark()
	log.Printf("Auflösung %s: %d×%d statt %d×%d", id, now.W, now.H, old.W, old.H)
	return now, nil
}

func (d *dispHub) drop(id string) {
	x := d.m[id]
	if x == nil {
		return
	}
	delete(d.m, id)
	if err := resetMode(id, x.old); err != nil {
		log.Printf("Auflösung zurückstellen: %v", err)
	} else {
		log.Printf("Auflösung %s: wieder %d×%d", id, x.old.W, x.old.H)
	}
	d.mark()
}

// free gibt einen Monitor frei. Mit wait bleibt die Auflösung noch kurz, falls sich derselbe gleich neu verbindet.
func (d *dispHub) free(owner any, id string, wait bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	x := d.m[id]
	if x == nil || !x.owners[owner] {
		return
	}
	delete(x.owners, owner)
	if len(x.owners) > 0 {
		return
	}
	if !wait {
		d.drop(id)
		return
	}
	var t *time.Timer
	t = time.AfterFunc(d.grace, func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		if d.m[id] == x && x.timer == t {
			d.drop(id)
		}
	})
	x.timer = t
}

// oneMonitor macht aus "" den Hauptmonitor.
func oneMonitor(id string) string {
	ms := listMonitors()
	if len(ms) == 0 || id == "*" {
		return ""
	}
	return pickArea(ms, id).ID
}

// sameShape: Der Monitor ist schon 16:9
func sameShape(id string) bool {
	m, err := currentMode(id)
	return err != nil || sameRatio(m.W, m.H, 16, 9)
}
func displayPossible() bool { return true }
