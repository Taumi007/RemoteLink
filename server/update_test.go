package main

import (
	"strings"
	"testing"
)

func TestUpdateVersion(t *testing.T) {
	version = "1.2.9"
	defer func() { version = "0.0.0" }()
	for v, ok := range map[string]bool{"1.2.10": true, "1.3.0": true, "2.0.0": true, "1.2.9": false, "1.2.8": false, "0.9.9": false, "": false, "1.3": false, "../x": false, "1.3.0/..": false, "1.3.0\n": false} {
		if (checkVersion(v) == nil) != ok {
			t.Errorf("%q", v)
		}
	}
	h := strings.Repeat("aB", 32)
	if checksum(h+"  a.exe\n"+strings.Repeat("00", 32)+" *b.exe\r\n", "a.exe") != strings.ToLower(h) || checksum(h+"  xa.exe", "a.exe") != "" {
		t.Error("Prüfsumme")
	}
}
