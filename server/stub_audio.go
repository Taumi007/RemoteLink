//go:build !windows

package main

import (
	"log"
	"math"
	"time"
)

// Testton 440 Hz links, 660 Hz rechts
func captureAudio(o *audioOut, mute bool, stop chan struct{}) {
	log.Printf("Ton an, stumm %v, sparsam %v", mute, o.low)
	defer log.Print("Ton aus")
	o.format(48000)
	t := time.NewTicker(10 * time.Millisecond)
	defer t.Stop()
	start, n := time.Now(), 0
	for {
		select {
		case <-stop:
			return
		case <-t.C:
		}
		var p []float32
		for end := int(time.Since(start).Seconds() * 48000); n < end; n++ {
			x := 2 * math.Pi * float64(n) / 48000
			p = append(p, float32(0.4*math.Sin(440*x)), float32(0.4*math.Sin(660*x)))
		}
		o.samples(p, 2)
	}
}
