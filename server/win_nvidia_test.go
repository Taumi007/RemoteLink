//go:build windows && !mini

package main

import (
	"encoding/binary"
	"testing"
)

// Größen und Stellen nach nvapi.h (NVIDIA, MIT): falsch gezählt würde der Treiber die Angaben ablehnen
func TestWindowsNvidia(t *testing.T) {
	for _, c := range []struct {
		b    []byte
		want uint32
	}{{nvProfile("x"), 4116 | 1<<16}, {nvApp("x"), 12296 | 1<<16}, {nvSetting(nvPowerID, 1), 12320 | 1<<16}} {
		if v := binary.LittleEndian.Uint32(c.b); v != c.want {
			t.Errorf("%#x statt %#x", v, c.want)
		}
	}
	s := nvSetting(nvPowerID, 1)
	if binary.LittleEndian.Uint32(s[4100:]) != nvPowerID || binary.LittleEndian.Uint32(s[8220:]) != 1 {
		t.Error("falsche Stelle")
	}
	nvPower() // ohne NVIDIA-Karte: nichts tun und nicht abstürzen
	removeNvPower()
}
