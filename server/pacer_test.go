//go:build !mini

package main

import (
	"testing"
	"time"
)

func TestPacer(t *testing.T) {
	var p pacer
	p.start(time.Second / 75)
	now := p.next
	at := now.Add(5 * time.Millisecond)
	p.sync(13.34, gameMs(at.Sub(gameStart)))
	for i := 0; i < 60; i++ {
		was := p.next
		p.advance(now)
		if d := p.next.Sub(was); d < 12*time.Millisecond || d > 15*time.Millisecond {
			t.Fatal("Sprung", d)
		}
		now = p.next
		p.got = now
	}
	per := p.period
	if e := (p.next.Sub(p.at)%per + per) % per; e > 50*time.Microsecond && e < per-50*time.Microsecond {
		t.Fatal("nicht im Takt", e)
	}
	p.sync(16.7, 1) // passt nicht zur Bildrate: eigener Takt
	was := p.next
	if p.advance(now); p.next.Sub(was) != time.Second/75 {
		t.Fatal(p.next.Sub(was))
	}
	p.sync(-1, 5)
	if p.period != 16700*time.Microsecond {
		t.Fatal("Unsinn angenommen")
	}
}
