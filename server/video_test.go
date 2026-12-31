package main

import (
	"testing"
	"time"
)

func TestMotion(t *testing.T) {
	m := newMotion(1920, 1080)
	now := time.Now()
	step := func(n int, on func(x, y int) bool) {
		c := make([]bool, m.tw*m.th)
		for i := range c {
			c[i] = on(i%m.tw, i/m.tw)
		}
		for ; n > 0; n-- {
			now = now.Add(33 * time.Millisecond)
			m.add(c, 1920, 1080, now)
		}
	}
	none := func(x, y int) bool { return false }
	step(20, func(x, y int) bool { return y == 16 && x > 25 || x == 3 && y == 3 })
	if m.on {
		t.Fatal("Uhr und Einfügemarke sind kein Video")
	}
	step(3, func(x, y int) bool { return x < 20 && y < 12 })
	step(20, none)
	if m.on {
		t.Fatal("einmaliges Umblättern ist kein Video")
	}
	film := func(x, y int) bool { return x >= 5 && x < 12 && y >= 4 && y < 9 || x == 29 && y == 16 }
	step(5, film)
	if want := (rect{5 * 64, 4 * 64, 7 * 64, 5 * 64}); !m.on || m.area != want {
		t.Fatalf("%v %v", m.on, m.area)
	}
	step(20, none)
	if m.on {
		t.Fatal("hört nicht auf")
	}
	step(5, func(x, y int) bool { return true })
	if want := (rect{0, 0, 1920, 1080}); m.area != want {
		t.Fatal(m.area)
	}
}

func TestFlow(t *testing.T) {
	var f flow
	now := time.Now()
	for i := 0; i < 50; i++ { // 40 ms Laufzeit, 16 ms Takt: mehrere Bilder dürfen unterwegs sein
		if !f.room(now) {
			t.Fatal("bremst ohne Grund", i)
		}
		f.out(now)
		now = now.Add(16 * time.Millisecond)
		for len(f.sent) > 0 && now.Sub(f.sent[0]) >= 40*time.Millisecond {
			f.ack(now)
		}
	}
	for i := 0; i < 20 && f.room(now); i++ {
		f.out(now)
		now = now.Add(16 * time.Millisecond)
	}
	if n := len(f.sent); n > 9 {
		t.Fatal("Stau wächst", n)
	}
}

func TestNV12(t *testing.T) {
	src := make([]byte, 4*4*4)
	for i := 0; i < 16; i++ {
		copy(src[i*4:], []byte{0, 0, 255, 0})
	}
	d := make([]byte, 24)
	toNV12(d, src, 4, 4, 4)
	if d[0] != 63 && d[0] != 62 || d[16] != 102 && d[16] != 103 || d[17] != 240 && d[17] != 239 {
		t.Fatal(d)
	}
	toNV12(d, make([]byte, 64), 4, 4, 4)
	if d[5] != 16 || d[20] != 128 {
		t.Fatal(d)
	}
}

func BenchmarkNV12(b *testing.B) {
	src, d := make([]byte, 1920*1080*4), make([]byte, 1920*1080*3/2)
	for i := 0; i < b.N; i++ {
		toNV12(d, src, 1920, 1920, 1080)
	}
}
