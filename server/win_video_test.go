//go:build windows && !mini

package main

import (
	"os"
	"testing"
	"time"
)

func TestWindowsEncoder(t *testing.T) {
	for _, c := range []byte{codecH264, codecHEVC} {
		for _, hw := range []bool{true, false} {
			l, err := enumEncoders(c, hw)
			t.Logf("Codec %d Hardware %v: %d Encoder %v", c, hw, len(l), err)
		}
	}
	w, h := 1920, 1080
	at := time.Now()
	e, err := newVideoEncoder(w, h, 60, 12000, codecH264|codecHEVC)
	if err != nil {
		t.Fatal(err)
	}
	codec, hw, name := e.Info()
	t.Logf("%s, Hardware %v, bereit nach %v", name, hw, time.Since(at))
	pix := make([]byte, w*h*4)
	nv := make([]byte, w*h*3/2)
	f, _ := os.Create(os.Getenv("VIDEOPROBE"))
	total, got := 0, 0
	at = time.Now()
	for i := 0; i < 90; i++ {
		for y := 0; y < h; y++ {
			for x := 0; x < w; x += 1 {
				o := (y*w + x) * 4
				pix[o], pix[o+1], pix[o+2] = 40, byte(x+i*4), byte(y)
			}
		}
		toNV12(nv, pix, w, w, h)
		s := time.Now()
		b, key, err := e.Encode(nv, i == 0 || i == 45)
		total += int(time.Since(s))
		if err != nil {
			t.Fatal(i, err)
		}
		if i == 0 || i == 45 {
			_, head := isKeyPacket(b, codec)
			if !key || !head {
				t.Fatalf("Bild %d: Schlüsselbild %v, Kopf %v, %d Bytes % x", i, key, head, len(b), b[:min(len(b), 40)])
			}
		} else if key {
			t.Fatal("unverlangtes Schlüsselbild", i)
		}
		if len(b) > 0 {
			got++
		}
		if f != nil {
			f.Write(b)
		}
		if i == 60 {
			e.SetRate(3000)
		}
	}
	t.Logf("%d von 90 Bildern, im Mittel %v je Bild", got, time.Duration(total/90))
	if got < 90 {
		t.Fatal("Encoder hält Bilder zurück")
	}
	e.Close()
	c := newCapturer("", false).(*winCapturer)
	defer c.Close()
	_, _, a, _ := c.Grab()
	a = append([]byte{}, a...)
	t.Logf("über die Grafikkarte: %v (Fehler %d)", c.dup.filled, c.dup.fails)
	g := newCapturer("", true)
	_, _, b, _ := g.Grab()
	diff := 0
	for i := range a {
		if i%4 != 3 && a[i] != b[i] {
			diff++
		}
	}
	g.Close()
	t.Logf("Unterschied der beiden Aufnahmearten: %d von %d Werten (Zeiger)", diff, len(a))
	if diff > len(a)/20 {
		t.Error("Bilder unterscheiden sich")
	}
	s := time.Now()
	for i := 0; i < 20; i++ {
		c.Grab()
	}
	gw, gh, _, _ := c.Grab()
	t.Logf("Aufnahme %dx%d: %v je Bild", gw, gh, time.Since(s)/21)
}
