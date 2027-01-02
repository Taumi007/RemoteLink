//go:build !windows

package main

import (
	"strings"
	"testing"
	"time"
)

func TestVmonHold(t *testing.T) {
	v := &vmonHub{owners: map[any]bool{}, grace: 50 * time.Millisecond}
	m := dispMode{3440, 1440, 120}
	t.Setenv("NOMON", "1")
	fakeVmon = "none"
	if on, err := v.hold(1, m, true); on || err != nil {
		t.Fatal("ohne Treiber darf die Automatik nichts tun", on, err)
	}
	if _, err := v.hold(1, m, false); err == nil {
		t.Fatal("ohne Treiber")
	}
	installVmon()
	t.Setenv("NOMON", "")
	if on, _ := v.hold(1, m, true); on {
		t.Fatal("echter Monitor ist an")
	}
	t.Setenv("NOMON", "1")
	if on, err := v.hold(1, m, true); !on || err != nil {
		t.Fatal(on, err)
	}
	v.hold(2, dispMode{1920, 1080, 60}, true) // zweiter Betrachter ändert nichts
	if l := listMonitors(); len(l) != 1 || l[0].W != 3440 {
		t.Fatal(l)
	}
	if a, b, c, d := v.rate(0, 240), v.rate(75, 240), v.rate(0, 60), v.rate(300, 240); a != 120 || b != 75 || c != 60 || d != 240 {
		t.Fatal(a, b, c, d)
	}
	v.free(1, true)
	time.Sleep(100 * time.Millisecond)
	if !v.active() {
		t.Fatal("der zweite schaut noch zu")
	}
	vmonWatch = 10 * time.Millisecond
	if v.hold(2, dispMode{1920, 1080, 60}, true); true { // der Wächter räumt einen echten Monitor wieder weg
		stray.Store(true)
		go v.guard(v.turn)
		for i := 0; i < 50 && stray.Load(); i++ {
			time.Sleep(10 * time.Millisecond)
		}
		if stray.Load() {
			t.Fatal("Wächter schläft")
		}
	}
	v.free(2, true)
	v.hold(3, m, true) // gleich wieder da
	time.Sleep(100 * time.Millisecond)
	if !v.active() {
		t.Fatal("zu früh aus")
	}
	v.free(3, true)
	time.Sleep(150 * time.Millisecond)
	if v.active() || len(listMonitors()) != 2 {
		t.Fatal("noch an")
	}
	if a, b := v.rate(0, 165), v.rate(200, 165); a != 165 || b != 165 {
		t.Fatal(a, b)
	}
	if x, y := vmonFast(dispMode{3840, 1600, 75}), vmonFast(dispMode{1920, 1080, 144}); x.Hz != 150 || y.Hz != 144 {
		t.Error(x, y)
	}
	if c := vmonConfig(m, dispMode{3440, 1440, 165}); !strings.Contains(c, "<refresh_rate>165<") {
		t.Fatal(c)
	}
	if c := vmonConfig(m); !strings.Contains(c, "<width>3440</width><height>1440</height><refresh_rate>120<") {
		t.Fatal(c)
	}
	fakeVmon = ""
}
