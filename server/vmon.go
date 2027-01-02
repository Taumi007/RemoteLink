//go:build !mini

package main

// Virtueller Monitor: ein Bildschirm ohne Bildschirm, für PCs, deren Monitor aus oder abgesteckt ist.
// Er ist nur da, solange ihn eine Verbindung braucht, und dann der einzige.

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type vmonHub struct {
	mu     sync.Mutex
	owners map[any]bool
	on     bool
	mode   dispMode
	timer  *time.Timer
	grace  time.Duration
	turn   int
}

var vmon = &vmonHub{owners: map[any]bool{}, grace: 10 * time.Second}

func vmonMark() string { return filepath.Join(dataDir(), "vmonitor.txt") }

// restoreVmon räumt nach einem Absturz auf.
func restoreVmon() {
	if _, err := os.Stat(vmonMark()); err == nil {
		log.Print("Virtueller Monitor nach Absturz ausgeschaltet")
		if err := vmonOff(); err != nil {
			log.Printf("Virtueller Monitor: %v", err)
		}
		os.Remove(vmonMark())
	}
}

// hold schaltet den virtuellen Monitor ein. Mit auto nur, wenn kein echter da ist.
func (v *vmonHub) hold(owner any, m dispMode, auto bool) (bool, error) {
	if m.W < 640 || m.H < 480 || m.W > 7680 || m.H > 4320 {
		m.W, m.H = 1920, 1080
	}
	m.W &^= 1
	m.H &^= 1
	m.Hz = min(max(m.Hz, 60), 240)
	v.mu.Lock()
	defer v.mu.Unlock()
	if !v.on && auto && (vmonState() != "off" || realMonitor()) {
		return false, nil
	}
	if v.timer != nil {
		v.timer.Stop()
		v.timer = nil
	}
	if v.on && (v.mode == m || len(v.owners) > 1 || len(v.owners) == 1 && !v.owners[owner]) { // ein anderer schaut schon zu
		v.owners[owner] = true
		return true, nil
	}
	os.WriteFile(vmonMark(), nil, 0o600)
	if err := vmonOn(m); err != nil {
		if vmonOff() == nil { // sonst räumt der nächste Start auf
			os.Remove(vmonMark())
		}
		v.on = false
		clear(v.owners)
		log.Printf("Virtueller Monitor: %v", err)
		return false, err
	}
	v.on, v.mode = true, m
	v.owners[owner] = true
	log.Printf("Virtueller Monitor eingeschaltet: %d×%d, %d Hz", m.W, m.H, m.Hz)
	v.turn++
	go v.guard(v.turn)
	return true, nil
}

// guard passt auf, dass er der einzige bleibt: Startet ein Spiel im Vollbild, schaltet Windows manchmal die echten Monitore
// wieder dazu, und das Spiel erscheint dort statt hier.
func (v *vmonHub) guard(turn int) {
	for n := 0; n < 10; {
		time.Sleep(vmonWatch)
		v.mu.Lock()
		if !v.on || v.turn != turn {
			v.mu.Unlock()
			return
		}
		if fixed, err := vmonAlone(v.mode); fixed || err != nil {
			n++
			log.Printf("Virtueller Monitor: andere Monitore waren wieder an, abgeschaltet: %v %v", fixed, err)
		}
		v.mu.Unlock()
	}
	log.Print("Virtueller Monitor: andere Monitore kommen immer wieder, bleibt jetzt so")
}

var vmonWatch = time.Second

func (v *vmonHub) off() {
	if !v.on {
		return
	}
	v.on = false
	if err := vmonOff(); err != nil {
		log.Printf("Virtueller Monitor ausschalten: %v", err)
		return
	}
	os.Remove(vmonMark())
	log.Print("Virtueller Monitor ausgeschaltet")
}

// free: Mit wait bleibt er noch kurz an, falls sich derselbe gleich neu verbindet.
func (v *vmonHub) free(owner any, wait bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if !v.owners[owner] {
		return
	}
	delete(v.owners, owner)
	if len(v.owners) > 0 {
		return
	}
	if !wait {
		v.off()
		return
	}
	var t *time.Timer
	t = time.AfterFunc(v.grace, func() {
		v.mu.Lock()
		defer v.mu.Unlock()
		if v.timer == t && len(v.owners) == 0 {
			v.timer = nil
			v.off()
		}
	})
	v.timer = t
}

func (v *vmonHub) active() bool { v.mu.Lock(); defer v.mu.Unlock(); return v.on }

// vmonFast: Der virtuelle Monitor läuft doppelt so schnell, wie drüben angezeigt wird. Bei gleicher Bildrate gehen zwei Uhren
// nie ganz gleich, und jedes Mal, wenn sie sich überholen, fehlt ein Bild. Aus doppelt so vielen lässt sich gleichmäßig auswählen.
func vmonFast(m dispMode) dispMode {
	if m.Hz*2 <= 240 {
		m.Hz *= 2
	}
	return m
}

// rate ist die Bildrate der Übertragung: wie gewünscht, höchstens die des Monitors. Ohne Wunsch zählt beim virtuellen
// Monitor die bestellte Bildrate, nicht die doppelte.
func (v *vmonHub) rate(fps, hz int) int {
	if fps == 0 {
		v.mu.Lock()
		if fps = hz; v.on {
			fps = v.mode.Hz
		}
		v.mu.Unlock()
	}
	if hz > 0 && fps > hz {
		return hz
	}
	return fps
}

// vmonConfig ist die Einstellungsdatei des Treibers: die gewünschte Auflösung und ein paar übliche.
// more sind die Auflösungen der echten Monitore: Spiele merken sich ihre und starten sonst ohne Bild.
func vmonConfig(m dispMode, more ...dispMode) string {
	var b strings.Builder
	b.WriteString("<?xml version='1.0' encoding='utf-8'?>\n<vdd_settings>\n<monitors><count>1</count></monitors>\n<gpu><friendlyname>default</friendlyname></gpu>\n<resolutions>\n")
	seen := map[dispMode]bool{}
	all := []dispMode{vmonFast(m), m, {m.W, m.H, 60}, {m.W, m.H, 75}, {1920, 1080, 60}, {2560, 1440, 60}, {3840, 2160, 60}, {1280, 720, 60}, {3440, 1440, 60}, {2560, 1080, 60}, {1600, 900, 60}, {1024, 768, 60}}
	for _, x := range append(all, more...) {
		if !seen[x] && len(seen) < 64 {
			seen[x] = true
			fmt.Fprintf(&b, "<resolution><width>%d</width><height>%d</height><refresh_rate>%d</refresh_rate></resolution>\n", x.W, x.H, x.Hz)
		}
	}
	b.WriteString("</resolutions>\n<logging><SendLogsThroughPipe>false</SendLogsThroughPipe><logging>false</logging><debuglogging>false</debuglogging></logging>\n" +
		"<colour><SDR10bit>false</SDR10bit><HDRPlus>false</HDRPlus><ColourFormat>RGB</ColourFormat></colour>\n" +
		"<cursor><HardwareCursor>true</HardwareCursor><CursorMaxX>128</CursorMaxX><CursorMaxY>128</CursorMaxY><AlphaCursorSupport>true</AlphaCursorSupport><XorCursorSupportLevel>2</XorCursorSupportLevel></cursor>\n" +
		"<edid><CustomEdid>false</CustomEdid><PreventSpoof>false</PreventSpoof><EdidCeaOverride>false</EdidCeaOverride></edid>\n</vdd_settings>\n")
	return b.String()
}
