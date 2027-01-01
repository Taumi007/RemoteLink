//go:build !windows

package main

import (
	"log"
	"os"
	"strings"
)

func newGameSource(w gameWish, why string) (gameSource, error) { return newCPUGame(w, "nur im Test") }
func benchEncoder(w gameWish) benchResult                      { return benchCPU(w) }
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
