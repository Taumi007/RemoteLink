package main

import (
	"encoding/binary"
	"testing"
)

func TestAudioMix(t *testing.T) {
	at := func(b []byte, i int) int { return int(int16(binary.LittleEndian.Uint16(b[1+i*2:]))) }
	near := func(a, b int) bool { return a-b < 2 && b-a < 2 }
	o := &audioOut{q: make(chan []byte, 9)}
	o.format(48000)
	<-o.q
	o.samples([]float32{0.5, -0.5, 2, -2}, 2)
	if b := <-o.q; len(b) != 9 || !near(at(b, 0), 16384) || !near(at(b, 1), -16384) || at(b, 2) != 32767 || at(b, 3) != -32768 {
		t.Fatal("stereo", b)
	}
	o.samples([]float32{0.1, 0, 0.1, 0.9, 0.1, 0}, 6) // 5.1: Mitte kommt auf beide Seiten, Tieftöner nicht
	if b := <-o.q; !near(at(b, 0), 7864) || !near(at(b, 1), 2294) {
		t.Fatal("5.1", at(b, 0), at(b, 1))
	}
	for i := 0; i < 10; i++ {
		o.samples(make([]float32, 9600), 2)
	}
	if n := len(o.q); n != 5 {
		t.Fatal("bei Stille soll nach einer halben Sekunde nichts mehr kommen", n)
	}
	l := &audioOut{q: make(chan []byte, 9), low: true}
	l.format(48000)
	<-l.q
	l.samples([]float32{0.5, 0.5, 0.5}, 1)
	l.samples([]float32{0.5}, 1)
	if a, b := <-l.q, <-l.q; len(a) != 3 || len(b) != 3 || !near(at(a, 0), 16384) || !near(at(b, 0), 16384) {
		t.Fatal("sparsam", a, b)
	}
}

func TestMiniVersion(t *testing.T) {
	h := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  "
	if v := miniVersion(h + "remotelink-server-x64.exe\n" + h + "RemoteLink-Mini-Server-1.9.0-Windows7.exe\n"); v != "1.9.0" {
		t.Fatal(v)
	}
	if v := miniVersion(h + "RemoteLink-Mini-Server-x-Windows7.exe\n" + h + "remotelink-server-x64.exe\n"); v != "" {
		t.Fatal(v)
	}
}
