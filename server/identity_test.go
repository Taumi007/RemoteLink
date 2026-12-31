package main

import (
	"bytes"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFixedKey(t *testing.T) {
	d := t.TempDir()
	_, a, ok, err := serverCert(d)
	_, b, ok2, err2 := serverCert(d)
	if err != nil || err2 != nil || !ok || !ok2 || !bytes.Equal(a, b) {
		t.Fatal("Schlüssel bleibt nicht gleich")
	}
	os.WriteFile(filepath.Join(d, "schluessel.pem"), []byte("kaputt"), 0o600)
	if _, c, ok, err := serverCert(d); err != nil || !ok || bytes.Equal(a, c) {
		t.Fatal("kaputte Datei wird nicht ersetzt")
	}
	if _, _, ok, err := serverCert(filepath.Join(d, "gibtsnicht")); err != nil || ok {
		t.Fatal("nicht speicherbar darf nicht als dauerhaft gelten")
	}
}

func TestChangePassword(t *testing.T) {
	f := filepath.Join(t.TempDir(), "server.json")
	os.WriteFile(f, []byte(`{"salt":"AAAAAAAAAAAAAAAAAAAAAA==","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","port":5980,"viewOnly":false,"spaeter":7}`), 0o600)
	cfg, err := loadConfig(f)
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{cfg: cfg, book: newBook(false, t.TempDir()), conns: map[net.Conn]string{}}
	s.pwKey.Store(cfg.Key)
	k := bytes.Repeat([]byte{7}, 32)
	if s.changePassword(k[:5], "x") == nil || s.changePassword(make([]byte, 32), "x") == nil {
		t.Fatal("unvollständig oder gleich muss abgelehnt werden")
	}
	mine, a := net.Pipe()
	other, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	s.conns[mine], s.conns[other] = "x", "y"
	if err := s.changePassword(k, "x"); err != nil {
		t.Fatal(err)
	}
	n, err := loadConfig(f)
	raw, _ := os.ReadFile(f)
	if err != nil || !bytes.Equal(n.Key, k) || !bytes.Equal(n.Salt, cfg.Salt) || !n.Strong || !strings.Contains(string(raw), "spaeter") || !bytes.Equal(s.key(), k) {
		t.Fatal(string(raw))
	}
	other.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	if _, err := other.Write(nil); err == nil {
		t.Fatal("andere Verbindung bleibt offen")
	}
	mine.SetWriteDeadline(time.Now().Add(20 * time.Millisecond))
	if _, err := mine.Write([]byte{1}); !os.IsTimeout(err) {
		t.Fatal("eigene Verbindung wurde getrennt", err)
	}
}

func TestLoginBook(t *testing.T) {
	d := t.TempDir()
	b := newBook(true, d)
	b.grace = 30 * time.Millisecond
	var told []string
	b.tell = func(s string) { told = append(told, s) }
	x, y := b.enter("10.0.0.5", "Laptop\n<b>"), b.enter("10.0.0.5", "Laptop")
	x()
	y()
	z := b.enter("10.0.0.5", "Laptop") // Neuverbinden gehört zur selben Sitzung
	z()
	time.Sleep(120 * time.Millisecond)
	g := guard{m: map[string]*guardEntry{}, strict: true}
	for i := 0; i < 7; i++ {
		b.wrong("10.0.0.9", g.result("10.0.0.9", false))
	}
	if w := g.blocked("10.0.0.9"); w < 100*time.Second || w > 2*time.Minute {
		t.Fatal("Sperre wächst nicht", w)
	}
	for i := 0; i < 20; i++ {
		g.result("10.0.0.9", false)
	}
	if w := g.blocked("10.0.0.9"); w > 15*time.Minute {
		t.Fatal("Sperre zu lang", w)
	}
	l := newBook(true, d).entries()
	j, _ := json.Marshal(l)
	if len(l) != 3 || l[0].What != "an" || l[1].What != "ab" || l[2].N != 7 || strings.Contains(l[0].Name, "\n") || len(told) != 2 {
		t.Fatal(string(j), told)
	}
	off := newBook(false, t.TempDir())
	off.tell = func(string) { t.Fatal("Meldung trotz Aus") }
	off.enter("a", "b")()
	off.wrong("a", 5)
	if len(off.entries()) != 0 {
		t.Fatal("schreibt trotz Aus")
	}
}
