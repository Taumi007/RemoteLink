package main

// Parameter der stillen Einrichtung (Mini-Server). Ohne Windows-Aufrufe, damit sie überall testbar sind.

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const minPassword = 14

type silentOpts struct {
	Password, PasswordFile, Result string
	Port                           int // 0 = bisherigen behalten
	Uninstall                      bool
}

func checkPassword(pw string) error {
	if utf8.RuneCountInString(pw) < minPassword {
		return fmt.Errorf("Das Passwort braucht mindestens %d Zeichen, zum Beispiel vier Wörter.", minPassword)
	}
	return nil
}

// parseSilent liest die Parameter. Result ist auch bei einem Fehler gesetzt, damit er gemeldet werden kann.
// Fehlertexte nennen nie einen Wert: Es könnte ein Teil des Passworts sein.
func parseSilent(args []string) (silentOpts, error) {
	var o silentOpts
	var first error
	bad := func(f string, a ...any) {
		if first == nil {
			first = fmt.Errorf(f, a...)
		}
	}
	seen := map[string]bool{}
	for i, a := range args {
		name, val, has := strings.Cut(a, "=")
		if name = strings.ToLower(name); strings.HasPrefix(name, "-") {
			name = "/" + name[1:]
		}
		value := false
		switch name {
		case "/silent", "/uninstall":
		case "/password", "/passwordfile", "/port", "/result":
			value = true
		default:
			bad("Parameter %d ist unbekannt. Werte mit Leerzeichen gehören in Anführungszeichen.", i+1)
			continue
		}
		if seen[name] {
			bad("%s ist doppelt angegeben.", name)
			continue
		}
		seen[name] = true
		if value && val == "" {
			bad("Bei %s fehlt der Wert.", name)
			continue
		}
		if !value && has {
			bad("%s hat keinen Wert.", name)
			continue
		}
		switch name {
		case "/uninstall":
			o.Uninstall = true
		case "/password":
			o.Password = val
			if err := checkPassword(val); err != nil {
				bad("%v", err)
			}
		case "/passwordfile":
			o.PasswordFile = val
		case "/port":
			n, err := strconv.ParseUint(val, 10, 16)
			if err != nil || n == 0 {
				bad("/port muss zwischen 1 und 65535 liegen.")
			}
			o.Port = int(n)
		case "/result":
			o.Result = val
		}
	}
	switch {
	case !seen["/silent"]:
		bad("Ohne Fenster geht es nur mit /silent.")
	case seen["/password"] && seen["/passwordfile"]:
		bad("Bitte nur eines angeben: /password oder /passwordfile.")
	case o.Uninstall && (seen["/password"] || seen["/passwordfile"] || seen["/port"]):
		bad("Zu /uninstall passt nur /result.")
	}
	return o, first
}

// takePassword liest das Passwort und löscht die Datei, auch wenn das Passwort nichts taugt.
func takePassword(path string) (string, error) {
	st, err := os.Stat(path)
	if err != nil || !st.Mode().IsRegular() || st.Size() > 4096 {
		return "", errors.New("Die Passwortdatei fehlt oder ist keine Textdatei.")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", errors.New("Die Passwortdatei ist nicht lesbar.")
	}
	if os.Remove(path) != nil {
		return "", errors.New("Die Passwortdatei lässt sich nicht löschen.")
	}
	pw, err := decodePassword(b)
	if err != nil {
		return "", err
	}
	return pw, checkPassword(pw)
}

// Notepad und PowerShell schreiben je nach Fassung UTF-8 oder UTF-16. Im Zweifel lieber ablehnen als
// ein Passwort setzen, das so niemand eingeben würde.
func decodePassword(b []byte) (string, error) {
	var order binary.ByteOrder
	if bytes.HasPrefix(b, []byte{0xFF, 0xFE}) {
		order = binary.LittleEndian
	} else if bytes.HasPrefix(b, []byte{0xFE, 0xFF}) {
		order = binary.BigEndian
	}
	s := string(bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF}))
	if order != nil {
		u := make([]uint16, 0, len(b)/2)
		for i := 2; i+1 < len(b); i += 2 {
			u = append(u, order.Uint16(b[i:]))
		}
		s = string(utf16.Decode(u))
	}
	s = strings.TrimSuffix(strings.TrimSuffix(s, "\n"), "\r")
	switch {
	case !utf8.ValidString(s):
		return "", errors.New("Die Passwortdatei bitte als UTF-8 speichern.")
	case strings.IndexFunc(s, unicode.IsControl) >= 0:
		return "", errors.New("In der Passwortdatei darf nur eine Zeile mit dem Passwort stehen.")
	case s != strings.TrimSpace(s):
		return "", errors.New("In der Passwortdatei steht ein Leerzeichen vor oder nach dem Passwort.")
	}
	return s, nil
}
