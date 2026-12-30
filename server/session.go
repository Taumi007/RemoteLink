package main

// Fernsteuern ohne Passwort: Der Benutzer am PC erlaubt es per Knopf. Danach gilt für diese eine
// Sitzung ein zufälliger Schlüssel, mit dem sich jede weitere Verbindung wie mit dem Passwort ausweist.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"
)

const (
	sessionIdle = 10 * time.Minute // ohne Verbindung (Netzwechsel, Standby)
	sessionMax  = 12 * time.Hour
)

type grant struct {
	key     []byte
	conns   int
	last    time.Time
	created time.Time
}

type grants struct {
	mu sync.Mutex
	m  map[string]*grant
}

func (g *grants) sweep() {
	for k, x := range g.m {
		if time.Since(x.created) > sessionMax || x.conns == 0 && time.Since(x.last) > sessionIdle {
			delete(g.m, k)
		}
	}
}

func (g *grants) add() (string, []byte) {
	b := make([]byte, 48)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	id := base64.RawURLEncoding.EncodeToString(b[:16])
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sweep()
	g.m[id] = &grant{key: b[16:], last: time.Now(), created: time.Now()}
	return id, b[16:]
}

func (g *grants) key(id string) []byte {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sweep()
	if x := g.m[id]; x != nil {
		return x.key
	}
	return nil
}

// use zählt eine offene Verbindung; die Rückgabe beendet sie wieder.
func (g *grants) use(id string) func() {
	g.mu.Lock()
	defer g.mu.Unlock()
	x := g.m[id]
	if x == nil {
		return func() {}
	}
	x.conns++
	return func() {
		g.mu.Lock()
		x.conns--
		x.last = time.Now()
		g.mu.Unlock()
	}
}

func (g *grants) drop(id string) {
	g.mu.Lock()
	delete(g.m, id)
	g.mu.Unlock()
}

// askCode ergibt auf beiden Seiten dieselbe Zahl, sofern niemand dazwischen sitzt. Der Server legt
// sich vorher auf seinen Zufallswert fest; so lässt sich keine passende Zahl herbeirechnen.
func askCode(fp, cnonce, snonce []byte) string {
	h := sha256.New()
	h.Write([]byte("remotelink-code|"))
	h.Write(fp)
	h.Write(cnonce)
	h.Write(snonce)
	n := binary.BigEndian.Uint64(h.Sum(nil)) % 1000000
	return fmt.Sprintf("%03d %03d", n/1000, n%1000)
}

func (s *Server) askSession(c *frameConn, name, ip string) error {
	no := func(e string) error { return c.writeJSON(map[string]any{"ok": false, "error": e}) }
	if !s.cfg.AllowSession {
		return no("noask")
	}
	c.SetDeadline(time.Now().Add(15 * time.Second))
	sn := make([]byte, 32)
	if _, err := rand.Read(sn); err != nil {
		return err
	}
	commit := sha256.Sum256(sn)
	if err := c.writeJSON(map[string]any{"ok": true, "commit": commit[:]}); err != nil {
		return err
	}
	var m struct {
		Cnonce []byte `json:"cnonce"`
	}
	if err := c.readJSON(&m, 4<<10); err != nil {
		return err
	}
	if len(m.Cnonce) != 32 {
		return errors.New("ungültige Anfrage")
	}
	if err := c.writeJSON(map[string]any{"snonce": sn}); err != nil {
		return err
	}
	what := "fernsteuern. Es kann dann alles bedienen und Dateien übertragen."
	if s.cfg.ViewOnly {
		what = "ansehen. Es kann nur zusehen."
	}
	c.SetDeadline(time.Now().Add(90 * time.Second))
	switch s.cast.ask(name, ip, "möchte diesen PC "+what+"\n\nDort muss dieselbe Zahl stehen: "+askCode(s.fp, m.Cnonce, sn)+"\n\nErlauben? Im Zweifel „Nein“.") {
	case askBusy:
		return no("busy")
	case askNo:
		log.Printf("Sitzung abgelehnt: %s", ip)
		return no("denied")
	}
	id, key := s.grants.add()
	log.Printf("Sitzung ohne Passwort erlaubt: %s", ip)
	if err := c.writeJSON(map[string]any{"ok": true, "sid": id, "key": key}); err != nil {
		s.grants.drop(id)
		return err
	}
	return nil
}
