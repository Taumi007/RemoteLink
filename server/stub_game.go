//go:build !windows

package main

import (
	"log"
	"net"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
)

func newGameSource(w gameWish, why string) (gameSource, error) { return newCPUGame(w, "nur im Test") }
func benchEncoder(w gameWish, _ bool) benchResult              { return benchCPU(w) }
func linkMbit(net.Conn) int                                    { n, _ := strconv.Atoi(os.Getenv("LINK")); return n }
func frontInfo() string                                        { return "" }
func monitorHz(string) int                                     { return 60 }
func monitorSize(string) (int, int)                            { return 1280, 720 }
func gameBoost() func()                                        { return func() {} }

// Im Test versteckt eine Datei den Mauszeiger
func cursorVisible() bool {
	f := os.Getenv("BEWEGUNG")
	_, err := os.Stat(f + ".zeiger")
	return f == "" || err != nil
}

type testPads struct{ rumble func(int, byte, byte) }

func newPads(r func(int, byte, byte)) padHub { return &testPads{r} }
func (p *testPads) set(n int, b []byte) error {
	log.Printf("pad %d % x", n, b)
	if strings.HasPrefix(string(b), "\x10\x00") {
		p.rumble(n, 200, 100)
	}
	return nil
}
func (p *testPads) remove(n int) { log.Printf("pad %d weg", n) }
func (p *testPads) close()       {}
func padDriver() bool            { return true }
func installPadDriver() error    { return nil }

// Messfenster: ein Quadrat im Testbild. PROBE=stumm: der Klick kommt nie an
var fakeProbe atomic.Int32 // 0 = aus, 1 = schwarz, 2 = weiß

type testProbe struct{}

func newProber(string) (prober, probeAt, error) {
	fakeProbe.Store(1)
	w, h := monitorSize("")
	return testProbe{}, probeAt{40, 40, 96, w, h}, nil
}
func (testProbe) hit() (float64, error) {
	if os.Getenv("PROBE") != "stumm" {
		fakeProbe.Store(3 - fakeProbe.Load())
	}
	return gameClock(), nil
}
func (testProbe) close() { fakeProbe.Store(0) }
func drawProbe(p []byte, w int) {
	if c := fakeProbe.Load(); c > 0 {
		for y := 40; y < 136; y++ {
			for x := 40; x < 136; x++ {
				o := (y*w + x) * 4
				p[o], p[o+1], p[o+2] = byte((c-1)*255), byte((c-1)*255), byte((c-1)*255)
			}
		}
	}
}
