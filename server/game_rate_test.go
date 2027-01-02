//go:build !mini

package main

import (
	"testing"
	"time"
)

type rateSource struct{ gameSource }

func (rateSource) setRate(int) {}

// Kommt die App nicht nach, geht die Datenrate hinunter und pendelt nicht gleich wieder hinauf.
func TestGameRate(t *testing.T) {
	g := &gameSession{src: rateSource{}, top: 1000000, rate: 1000000, fps: 60}
	now := time.Now()
	g.lower(now)
	g.lower(now)
	if g.rate != 490000 || g.limit(now.Add(30*time.Second)) != 539000 {
		t.Fatal(g.rate, g.limit(now))
	}
	if g.lidD != 2*time.Minute || g.limit(now.Add(3*time.Minute)) != 1000000 {
		t.Fatal(g.lidD)
	}
	for i := 0; i < 50; i++ {
		g.lower(now)
	}
	if g.rate < 1500 || g.lidD > 15*time.Minute {
		t.Fatal(g.rate, g.lidD)
	}
}
