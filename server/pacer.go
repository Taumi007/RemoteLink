//go:build !mini

package main

import (
	"math"
	"sync"
	"time"
)

// pacer gibt den Takt vor, in dem Bilder geholt werden. Die App meldet, wann ihr Bildschirm das nächste Bild braucht. Ohne
// das gehen zwei Uhren nebeneinander her: Kommen die Bilder knapp um den Anzeigezeitpunkt an, zeigt der Bildschirm eines
// doppelt und lässt eines aus, und Drehungen ruckeln.
type pacer struct {
	mu     sync.Mutex
	step   time.Duration // 0 = jedes neue Bild
	next   time.Time
	period time.Duration // genau gemessen
	at     time.Time     // zu diesem Zeitpunkt, und danach alle period
	got    time.Time
}

func (p *pacer) start(step time.Duration) { p.step, p.next = step, time.Now() }

// sync: period in ms, at in der Uhr von gameClock
func (p *pacer) sync(period, at float64) {
	if !(period > 2 && period < 100) || !(at > 0 && at < 1e12) {
		return
	}
	p.mu.Lock()
	p.period, p.at, p.got = time.Duration(period*1e6), gameStart.Add(time.Duration(at*1e6)), time.Now()
	p.mu.Unlock()
}

// advance rückt auf den nächsten Zeitpunkt vor.
func (p *pacer) advance(now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.step == 0 {
		return
	}
	step := p.step
	on := p.period > 0 && now.Sub(p.got) < 5*time.Second && math.Abs(float64(p.period-step)) < float64(step)*0.03
	if on {
		step = p.period
	}
	if p.next = p.next.Add(step); now.Sub(p.next) > step {
		p.next = now
	}
	if on { // sanft hinschieben, höchstens ein Dreißigstel je Bild
		e := (p.next.Sub(p.at)%step + step) % step
		if e > step/2 {
			e -= step
		}
		p.next = p.next.Add(-max(-step/30, min(step/30, e)))
	}
}
