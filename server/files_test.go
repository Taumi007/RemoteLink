package main

import (
	"net"
	"runtime"
	"testing"
)

// Prüft nur die Regel; es wird nichts gelöscht.
func TestDeletable(t *testing.T) {
	m := map[string]bool{"/": false, "": false, "a/b": false, "/x/..": false, "//": false, "/home/x/datei": true}
	if runtime.GOOS == "windows" {
		m = map[string]bool{"/": false, "": false, `\\`: false, "//": false, `C:`: false, `C:\`: false, `C:\x\..`: false, `a\b`: false, `C:x`: false, `\\srv\daten`: false, `\\srv\daten\`: false, `\\srv\daten\x`: true, `C:\x\datei`: true}
	}
	for p, want := range m {
		if deletable(p) != want {
			t.Errorf("%q: erwartet %v", p, want)
		}
	}
}

func TestLocalAddr(t *testing.T) {
	for a, want := range map[string]bool{"192.168.1.5": true, "10.8.0.2": true, "100.100.1.1": true, "8.8.8.8": false, "100.128.0.1": false, "fe80::1": true, "2001:db8::1": false, "::ffff:192.168.0.3": true} {
		if localAddr(net.ParseIP(a)) != want {
			t.Errorf("%s: erwartet %v", a, want)
		}
	}
}
