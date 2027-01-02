//go:build windows && !mini

package main

import (
	"os"
	"testing"
	"time"
)

// Mit dem echten Treiber: VMONTEST=1, verändert den PC und räumt danach auf
func TestWindowsVmon(t *testing.T) {
	t.Logf("Zustand %q, echter Monitor %v, Monitore %v", vmonState(), realMonitor(), listMonitors())
	if os.Getenv("VMONTEST") == "" {
		t.Skip("nur auf einem Wegwerf-PC")
	}
	pSetDpiCtx.Call(^uintptr(3)) // wie im richtigen Programm: echte Bildpunkte
	before := listMonitors()
	b := time.Now()
	if err := installVmon(); err != nil {
		t.Fatal(err)
	}
	defer removeVmon()
	t.Logf("installiert in %v, Zustand %q, Monitore %v", time.Since(b), vmonState(), listMonitors())
	if vmonState() != "off" {
		t.Fatal("sollte aus sein")
	}
	os.MkdirAll(dataDir(), 0o700)
	for _, m := range []dispMode{{3440, 1440, 120}, {3840, 1600, 75}} {
		b = time.Now()
		if on, err := vmon.hold(t, m, false); !on || err != nil {
			t.Fatal(on, err)
		}
		l := listMonitors()
		if len(l) == 0 {
			t.Fatal("kein Monitor")
		}
		c, err := currentMode(l[0].ID)
		t.Logf("an in %v: %v %v %v, echter Monitor %v", time.Since(b), l, c, err, realMonitor())
		if len(l) != 1 || l[0].W != m.W || l[0].H != m.H {
			t.Error("nicht der einzige oder falsche Auflösung")
		}
		if c.Hz != 2*m.Hz {
			t.Errorf("%d Hz statt %d", c.Hz, 2*m.Hz)
		}
		for _, codec := range []byte{codecH264} {
			s, err := newGameSource(gameWish{Codecs: codec}, "")
			if err != nil {
				t.Errorf("Spielemodus: %v", err)
				continue
			}
			n, stop := 0, make(chan struct{})
			go func() { time.Sleep(3 * time.Second); close(stop) }()
			err = s.run(stop, func() bool { return true }, func(p gamePacket) { n++ })
			i := s.info()
			if i.FPS != m.Hz || i.Hz != 2*m.Hz {
				t.Errorf("%d Bilder/s bei %d Hz", i.FPS, i.Hz)
			}
			s.close()
			t.Logf("Spielemodus: %d Bilder, %s GPU %v %s %v", n, i.Name, i.GPU, i.Why, err)
			if n == 0 {
				t.Error("kein Bild")
			}
		}
	}
	// Ein echter Monitor kommt dazwischen, wie beim Start mancher Spiele
	onDesktop(func() error {
		r, _, _ := pSetDisplay.Call(0, 0, 0, 0, 0x80|0x4)
		t.Logf("dazugeschaltet: %d", r)
		return nil
	})
	t.Logf("Monitore %v", listMonitors())
	time.Sleep(3 * time.Second)
	if l := listMonitors(); len(l) != 1 || l[0].W != 3840 {
		t.Errorf("nicht wieder allein: %v", l)
	}
	t.Logf("Vordergrund: %s, %d Auflösungen", frontInfo(), len(vmonSeen))
	vmon.free(t, false)
	time.Sleep(time.Second)
	t.Logf("aus: Zustand %q, Monitore %v", vmonState(), listMonitors())
	if vmonState() != "off" || len(listMonitors()) != len(before) {
		t.Error("nicht wie vorher")
	}
	removeVmon()
	if s := vmonState(); s != "none" {
		t.Errorf("nach dem Entfernen %q", s)
	}
}
