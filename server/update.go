package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Eigener Update-Weg des Servers. Der Server läuft als SYSTEM, die App nur als normaler Benutzer.
// Darum nimmt er von ihr kein Programm entgegen, sondern nur eine Versionsnummer, und holt sich
// die Datei selbst aus der offiziellen Veröffentlichung. Rückschritte sind ausgeschlossen.

// Variable nur für den Test: -ldflags "-X main.releaseURL=…"
var releaseURL = "https://github.com/Taumi007/RemoteLink/releases/download/"

var versionRe = regexp.MustCompile(`^\d{1,4}\.\d{1,4}\.\d{1,4}$`)

func newer(a, b string) bool {
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < 3 && i < len(x) && i < len(y); i++ {
		m, _ := strconv.Atoi(x[i])
		n, _ := strconv.Atoi(y[i])
		if m != n {
			return m > n
		}
	}
	return false
}

func checkVersion(v string) error {
	if !versionRe.MatchString(v) {
		return fmt.Errorf("ungültige Version")
	}
	if !newer(v, version) {
		return fmt.Errorf("Version %s ist nicht neuer als %s", v, version)
	}
	return nil
}

// checksum sucht den SHA-256-Wert einer Datei in einer Liste im Format von sha256sum.
func checksum(list, name string) string {
	for _, l := range strings.Split(list, "\n") {
		if f := strings.Fields(l); len(f) == 2 && strings.TrimPrefix(f[1], "*") == name && len(f[0]) == 64 {
			return strings.ToLower(f[0])
		}
	}
	return ""
}
