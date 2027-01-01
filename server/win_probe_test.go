//go:build windows && !mini

package main

import (
	"net"
	"testing"
	"time"
)

func TestWindowsProbe(t *testing.T) {
	defer gameBoost()()
	pSetDpiCtx.Call(^uintptr(3))
	p, at, err := newProber("")
	if err != nil {
		t.Fatal(err)
	}
	defer p.close()
	if _, _, err := newProber(""); err == nil {
		t.Error("zwei Messungen zugleich")
	}
	c := newCapturer("", false)
	defer c.Close()
	dark := func() bool {
		w, _, pix, err := c.Grab()
		if err != nil {
			t.Fatal(err)
		}
		return pix[((at.Y+at.S/4)*w+at.X+at.S/4)*4] < 128
	}
	time.Sleep(300 * time.Millisecond)
	if c := windowAt(at.X+48, at.Y+48); c == "Windows.UI.Core.CoreWindow" { // Ersteinrichtung von Windows 11 auf dem Testrechner
		if _, err := p.hit(); err == nil {
			t.Error("verdeckt und trotzdem getroffen")
		}
		t.Skipf("davor liegt %q", c)
	}
	if !dark() {
		t.Errorf("am Anfang nicht schwarz, davor %q", windowAt(at.X+48, at.Y+48))
	}
	for i := 0; i < 6; i++ {
		t0 := gameClock()
		done, err := p.hit()
		if err != nil {
			t.Fatal(err)
		}
		for dark() == (i%2 == 0) {
			if gameClock()-t0 > 1000 {
				t.Fatalf("Klick %d: kein Farbwechsel", i)
			}
			time.Sleep(time.Millisecond)
		}
		t.Logf("Klick %d: Fenster nach %.1f ms, im Bild nach %.1f ms", i, done-t0, gameClock()-t0)
	}
}

func TestWindowsRaw(t *testing.T) {
	for _, codec := range []byte{codecRaw, codecRaw12} {
		s, err := newGameSource(gameWish{Codecs: codec | codecH264, FPS: 30}, "")
		if err != nil {
			t.Fatal(err)
		}
		i, n, size := s.info(), 0, 0
		stop := make(chan struct{})
		time.AfterFunc(time.Second, func() { close(stop) })
		err = s.run(stop, func() bool { return true }, func(p gamePacket) {
			if n, size = n+1, len(p.data); codec == codecRaw && (p.data[3] != 255 || p.data[len(p.data)-1] != 255) {
				t.Error("viertes Byte")
			}
		})
		s.close()
		want := i.W * i.H * 4
		if codec == codecRaw12 {
			want = i.W * i.H * 3 / 2
		}
		t.Logf("%+v: %d Bilder", i, n)
		if err != nil || n == 0 || size != want || i.Codec != codec {
			t.Errorf("%v, %d Bilder, %d statt %d Byte", err, n, size, want)
		}
	}
}

func TestWindowsLink(t *testing.T) {
	c, err := net.Dial("udp", "8.8.8.8:53") // schickt nichts, wählt nur die Karte
	if err != nil {
		t.Skip(err)
	}
	defer c.Close()
	ip := c.LocalAddr().(*net.UDPAddr).IP
	l, err := net.ListenTCP("tcp", &net.TCPAddr{IP: ip})
	if err != nil {
		t.Skip(err)
	}
	defer l.Close()
	d, err := net.Dial("tcp", l.Addr().String())
	if err != nil {
		t.Skip(err)
	}
	defer d.Close()
	if n := linkMbit(d); n == 0 {
		t.Error("Geschwindigkeit der Netzwerkkarte unbekannt")
	} else {
		t.Logf("%v: %d Mbit/s", ip, n)
	}
}
