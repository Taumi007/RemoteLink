//go:build !mini

package main

import (
	"testing"
	"time"
)

func TestChooseMode(t *testing.T) {
	ms := []dispMode{{3840, 2160, 60}, {3440, 1440, 60}, {2560, 1440, 60}, {2560, 1440, 144}, {2560, 1080, 60}, {1920, 1080, 60}, {1280, 544, 60}, {1024, 768, 60}}
	for _, x := range []struct {
		cur  dispMode
		w, h int
		want dispMode
	}{
		{dispMode{3840, 2160, 60}, 3440, 1440, dispMode{3440, 1440, 60}},
		{dispMode{2560, 1440, 60}, 5120, 2160, dispMode{2560, 1080, 60}},
		{dispMode{3440, 1440, 144}, 16, 9, dispMode{2560, 1440, 144}}, // Fernseher: so groß es geht
		{dispMode{3440, 1440, 60}, 16, 9, dispMode{2560, 1440, 60}},
		{dispMode{1024, 768, 60}, 16, 9, dispMode{1920, 1080, 60}},
		{dispMode{1920, 1080, 60}, 5120, 1440, dispMode{}},
	} {
		if m, ok := chooseMode(ms, x.cur, x.w, x.h); m != x.want || ok != (x.want.W > 0) {
			t.Errorf("%v für %d×%d: %v", x.cur, x.w, x.h, m)
		}
	}
	if m := customMode(dispMode{2560, 1440, 60}, 3440, 1440); m.W != 2560 || m.H != 1072 {
		t.Error(m)
	}
	if m := customMode(dispMode{3440, 1440, 60}, 1920, 1080); m.W != 2560 || m.H != 1440 {
		t.Error(m)
	}
}

func TestPickRelease(t *testing.T) {
	a := `"assets":[{"name":"signiert.txt"}]`
	l := `[{"tag_name":"v1.13.0","prerelease":true,"assets":[]},{"tag_name":"mac-teil-1","draft":true,` + a + `},{"tag_name":"v1.9.0",` + a + `},{"tag_name":"v1.12.0","prerelease":true,` + a + `},{"tag_name":"v1.11.0",` + a + `}]`
	if v := pickRelease([]byte(l)); v != "1.12.0" {
		t.Error(v)
	}
	if v := pickRelease([]byte("kaputt")); v != "" {
		t.Error(v)
	}
}

// Auf dem Testrechner unter Windows wirklich, unter Linux nachgestellt
func TestDisplayHold(t *testing.T) {
	d := &dispHub{m: map[string]*dispHold{}, grace: 300 * time.Millisecond}
	id := oneMonitor("")
	old, err := currentMode(id)
	if err != nil {
		t.Skip(err)
	}
	w, h := 5, 4
	for _, r := range [][2]int{{21, 9}, {16, 9}, {4, 3}} {
		if _, ok := chooseMode(listModes(id), old, r[0]*100, r[1]*100); ok && !sameRatio(old.W, old.H, r[0], r[1]) {
			w, h = r[0], r[1]
			break
		}
	}
	m, err := d.hold("a", id, w*100, h*100)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%s: %v -> %v", id, old, m)
	if !sameRatio(m.W, m.H, w, h) {
		t.Fatal("falsches Seitenverhältnis")
	}
	if x := pickArea(listMonitors(), id); x.W != m.W || x.H != m.H {
		t.Fatal("Monitorliste", x)
	}
	d.hold("b", id, w*100, h*100)
	d.free("a", id, false)
	if x, _ := currentMode(id); x != m {
		t.Fatal("zu früh zurück", x)
	}
	d.free("b", id, true)
	d.hold("c", id, w*100, h*100) // kurz neu verbunden
	time.Sleep(600 * time.Millisecond)
	if x, _ := currentMode(id); x != m {
		t.Fatal("trotz Neuverbindung zurück", x)
	}
	d.free("c", id, true)
	time.Sleep(1500 * time.Millisecond)
	if x, _ := currentMode(id); x.W != old.W || x.H != old.H {
		t.Fatal("nicht zurückgestellt", x)
	}
	t.Logf("eigene Auflösung: %v", setCustom(id, customMode(old, 2100, 900)))
	resetMode(id, old)
	if x, _ := currentMode(id); x.W != old.W || x.H != old.H {
		t.Fatal("danach nicht zurückgestellt", x)
	}
}
