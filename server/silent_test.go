package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMiniSilentArgs(t *testing.T) {
	pw := "vier Wörter sind gut"
	for _, c := range []struct {
		args []string
		want silentOpts
	}{
		{[]string{"/silent"}, silentOpts{}},
		{[]string{"/SILENT", "/Password=" + pw + "=x"}, silentOpts{Password: pw + "=x"}},
		{[]string{"-silent", "-passwordfile=C:\\p.txt", "/port=5981", "/result=C:\\r.txt"}, silentOpts{PasswordFile: `C:\p.txt`, Port: 5981, Result: `C:\r.txt`}},
		{[]string{"/uninstall", "/silent", "/result=r"}, silentOpts{Uninstall: true, Result: "r"}},
	} {
		if o, err := parseSilent(c.args); err != nil || o != c.want {
			t.Errorf("%q: %+v %v", c.args, o, err)
		}
	}
	for _, s := range []string{
		"", "/password=" + pw, "/silent|/password=zu kurz", "/silent|/password=öäüöäüöäüöäüö", "/silent|/password", "/silent|/password=", "/silent|/passwordfile=", "/silent=1", "/silent|/silent",
		"/silent|/port=0", "/silent|/port=65536", "/silent|/port=-1", "/silent|/port=abc", "/silent|/port=", "/silent|/uninstal", "setup|/silent", "/silent|/password=" + pw + "|/passwordfile=x",
		"/silent|/uninstall|/port=5980", "/silent|/uninstall|/password=" + pw, "/silent|/uninstall=ja", "/silent|/?", "/silent|install",
	} {
		o, err := parseSilent(append(strings.Split(s, "|"), "/result=r.txt"))
		if err == nil || o.Result != "r.txt" {
			t.Errorf("%q angenommen: %+v %v", s, o, err)
		}
	}
	// Passwort ohne Anführungszeichen oder mit Tippfehler: darf nicht im Fehlertext landen
	for _, a := range [][]string{{"/silent", "/password=geheimes-Wort-1", "geheim"}, {"/silent", "/pasword=geheim"}, {"/silent", "/password=geheim"}, {"/silent", "/port=geheim"}} {
		if _, err := parseSilent(a); err == nil || strings.Contains(err.Error(), "geheim") {
			t.Errorf("%q: %v", a, err)
		}
	}
}

func TestMiniSilentPasswordFile(t *testing.T) {
	const pw = "vier Wörter sind gut"
	u16 := []byte{0xFF, 0xFE}
	for _, r := range pw + "\r\n" {
		u16 = append(u16, byte(r), byte(r>>8))
	}
	p := filepath.Join(t.TempDir(), "pw.txt")
	for i, c := range []struct {
		b  string
		ok bool
	}{
		{pw, true}, {pw + "\n", true}, {pw + "\r\n", true}, {"\xEF\xBB\xBF" + pw + "\r\n", true}, {string(u16), true},
		{pw + " \r\n", false}, {" " + pw, false}, {pw + "\r\nzweite", false}, {"vier W\xF6rter sind gut", false}, {"zu kurz", false}, {"", false}, {"\xFF\xFE", false},
	} {
		if err := os.WriteFile(p, []byte(c.b), 0o600); err != nil {
			t.Fatal(err)
		}
		got, err := takePassword(p)
		if (err == nil) != c.ok || c.ok && got != pw {
			t.Errorf("%d: %q %v", i, got, err)
		}
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Errorf("%d: Datei ist noch da", i)
		}
	}
	if _, err := takePassword(p); err == nil {
		t.Error("fehlende Datei angenommen")
	}
	if _, err := takePassword(filepath.Dir(p)); err == nil {
		t.Error("Ordner angenommen")
	}
}
