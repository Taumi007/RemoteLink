package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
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

// Öffentlicher Schlüssel, mit dem jede Veröffentlichung unterschrieben ist (bei einem Wechsel mehrere mit
// Komma). Muss gleich sein wie KEY in app/src/signed.js.
var updateKey = "KYIp4ISGuhTxqqo91D/fLUEBjSP4et5ELag1mtHIIsk="

const signedFile = "signiert.txt"

// signedList prüft die Unterschrift in Zeile 1 und liefert Version und Prüfsummenliste.
func signedList(b []byte) (v, list string, err error) {
	line, body, _ := strings.Cut(string(b), "\n")
	sig, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(line))
	ok := false
	for _, k := range strings.Split(updateKey, ",") {
		key, err := base64.StdEncoding.DecodeString(k)
		ok = ok || err == nil && len(key) == ed25519.PublicKeySize && ed25519.Verify(key, []byte(body), sig)
	}
	if !ok {
		return "", "", errors.New("Die Unterschrift des Updates stimmt nicht.")
	}
	head, list, _ := strings.Cut(body, "\n")
	return strings.TrimPrefix(head, "RemoteLink "), list, nil
}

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
