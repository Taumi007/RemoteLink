package main

// Fernsteuern ohne Passwort: Der Benutzer am PC erlaubt es per Knopf. Danach gilt für diese eine
// Sitzung ein zufälliger Schlüssel, mit dem sich jede weitere Verbindung wie mit dem Passwort ausweist.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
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
	// Nur bei Einladungen: gilt bis dahin und ab der ersten Benutzung nur noch für dieses Gerät
	invite time.Time
	ip     string
	view   bool // nur zusehen
	open   map[int]func()
	next   int
}

func (x *grant) unused() bool { return !x.invite.IsZero() && x.ip == "" }

type grants struct {
	mu sync.Mutex
	m  map[string]*grant
}

func (g *grants) sweep() {
	for k, x := range g.m {
		if x.unused() {
			if time.Now().After(x.invite) {
				delete(g.m, k)
			}
			continue
		}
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
	g.m[id] = &grant{key: b[16:], last: time.Now(), created: time.Now(), open: map[int]func(){}}
	return id, b[16:]
}

// invite ist eine Erlaubnis auf Vorrat, die man als Link verschicken kann.
func (g *grants) invite(d time.Duration, view bool) (string, []byte) {
	id, key := g.add()
	g.mu.Lock()
	x := g.m[id]
	x.invite, x.view = time.Now().Add(d), view
	g.mu.Unlock()
	return id, key
}

func (g *grants) key(id, ip string) []byte {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sweep()
	if x := g.m[id]; x != nil && (x.ip == "" || x.ip == ip) {
		return x.key
	}
	return nil
}

// claim bindet eine Einladung an das erste Gerät, das den Schlüssel nachgewiesen hat.
func (g *grants) claim(id, ip string) (view, ok bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	x := g.m[id]
	if x == nil {
		return false, false
	}
	if x.unused() {
		x.ip, x.created, x.last = ip, time.Now(), time.Now()
		log.Printf("Einladung benutzt: %s", ip)
	}
	return x.view, x.ip == "" || x.ip == ip
}

// revoke zieht alle Einladungen zurück und trennt, wer darüber verbunden ist.
func (g *grants) revoke() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	n := 0
	for k, x := range g.m {
		if !x.invite.IsZero() {
			delete(g.m, k)
			n++
			for _, f := range x.open {
				go f()
			}
		}
	}
	return n
}

func (g *grants) invites() (open, used int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sweep()
	for _, x := range g.m {
		if x.unused() {
			open++
		} else if !x.invite.IsZero() {
			used++
		}
	}
	return
}

// use zählt eine offene Verbindung; die Rückgabe beendet sie wieder.
func (g *grants) use(id string, end func()) func() {
	g.mu.Lock()
	defer g.mu.Unlock()
	x := g.m[id]
	if x == nil {
		end()
		return func() {}
	}
	x.conns++
	n := x.next
	x.next++
	x.open[n] = end
	return func() {
		g.mu.Lock()
		x.conns--
		delete(x.open, n)
		x.last = time.Now()
		g.mu.Unlock()
	}
}

// end zieht eine Erlaubnis zurück und trennt alles, was darüber läuft.
func (g *grants) end(id string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if x := g.m[id]; x != nil {
		delete(g.m, id)
		for _, f := range x.open {
			go f()
		}
	}
}

// Ein Neustart, den der Besuch selbst ausgelöst hat, soll seine Sitzung nicht beenden. Dafür wird die
// Erlaubnis kurz auf die Platte gelegt, lesbar nur für Administratoren, und beim Start wieder gelöscht.
type keptGrant struct {
	SID, IP string
	Key     []byte
	View    bool
	Invite  bool
	Created time.Time
	Until   time.Time
}

func (g *grants) keep(id, ip, file string) error {
	g.mu.Lock()
	x := g.m[id]
	g.mu.Unlock()
	if x == nil {
		return errors.New("Die Erlaubnis für diese Sitzung ist abgelaufen.")
	}
	b, err := json.Marshal(keptGrant{id, ip, x.key, x.view, !x.invite.IsZero(), x.created, time.Now().Add(20 * time.Minute)})
	if err != nil {
		return err
	}
	return writeSafe(file, b)
}

func (g *grants) restore(file string) {
	b, err := os.ReadFile(file)
	if err != nil {
		return
	}
	os.Remove(file)
	var k keptGrant
	if json.Unmarshal(b, &k) != nil || len(k.Key) != 32 || time.Now().After(k.Until) {
		return
	}
	x := &grant{key: k.Key, last: time.Now(), created: k.Created, ip: k.IP, view: k.View, open: map[int]func(){}}
	if k.Invite {
		x.invite = k.Created
	}
	g.mu.Lock()
	g.m[k.SID] = x
	g.mu.Unlock()
}

// restart startet den PC neu, auf Wunsch im abgesicherten Modus mit Netzwerk.
func (s *Server) restart(v *visitor, safe bool) error {
	file := filepath.Join(filepath.Dir(s.cfg.path), "neustart.json")
	if v.sid != "" {
		if err := s.grants.keep(v.sid, v.host, file); err != nil {
			return err
		}
	}
	n := v.name
	if n == "" {
		n = v.host
	}
	log.Printf("Neustart gewünscht von %s (abgesichert: %v)", v.host, safe)
	if err := restartPC(safe, n+" startet diesen PC über RemoteLink neu."); err != nil {
		os.Remove(file)
		return err
	}
	return nil
}

// shutdown fährt den PC herunter.
func (s *Server) shutdown(v *visitor) error {
	n := v.name
	if n == "" {
		n = v.host
	}
	log.Printf("Herunterfahren gewünscht von %s", v.host)
	return shutdownPC(n + " fährt diesen PC über RemoteLink herunter.")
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

// inviteControl läuft über 127.0.0.1: Einladungen ausstellen und zurückziehen. Ausgestellt wird erst nach
// Rückfrage durch den Dienst, sonst könnte jedes Programm auf dem PC heimlich Zugang verschaffen.
func (s *Server) inviteControl(c *frameConn, h *clientHello) error {
	if h.Op == "revoke" {
		s.grants.revoke()
	}
	if h.Op != "create" {
		open, used := s.grants.invites()
		return c.writeJSON(map[string]any{"ok": true, "open": open, "used": used, "allowSession": s.cfg.AllowSession})
	}
	if h.Minutes < 1 || h.Minutes > 24*60 {
		return errors.New("ungültige Dauer")
	}
	view := h.View || s.cfg.ViewOnly
	what := "bedienen und Dateien übertragen"
	if view {
		what = "ansehen, aber nichts bedienen"
	}
	c.SetDeadline(time.Now().Add(70 * time.Second))
	if !askUser("RemoteLink", fmt.Sprintf("Einladung zu diesem PC erstellen?\n\nWer den Link hat, kann diesen PC %s. Sie gilt %s und nur für ein Gerät im eigenen Netz oder VPN.", what, howLong(h.Minutes)), 60*time.Second) {
		return c.writeJSON(map[string]any{"ok": false, "error": "denied"})
	}
	id, key := s.grants.invite(time.Duration(h.Minutes)*time.Minute, view)
	log.Printf("Einladung erstellt, gültig %d Minuten", h.Minutes)
	if err := c.writeJSON(map[string]any{"ok": true, "sid": id, "key": key, "view": view}); err != nil {
		s.grants.drop(id)
		return err
	}
	return nil
}

func howLong(m int) string {
	if m >= 60 && m%60 == 0 {
		if m == 60 {
			return "eine Stunde"
		}
		return fmt.Sprintf("%d Stunden", m/60)
	}
	return fmt.Sprintf("%d Minuten", m)
}

// offer: Ein anderer PC bittet darum, von hier aus gesteuert zu werden. Es wird kein Schlüssel geschickt:
// Nach dem Ja öffnet sich hier die App und fragt dort ganz normal an, mit Vergleichszahl.
func (s *Server) offer(c *frameConn, h *clientHello, ip string) error {
	no := func(e string) error { return c.writeJSON(map[string]any{"ok": false, "error": e}) }
	if !s.cfg.AllowSession || mini {
		return no("noask")
	}
	if h.Port < 1 || h.Port > 65535 {
		return errors.New("ungültiger Port")
	}
	c.SetDeadline(time.Now().Add(60 * time.Second))
	switch s.cast.ask(h.Name, ip, "bittet dich, es von hier aus zu steuern.\n\nAnnehmen? RemoteLink fragt dann dort nach und öffnet den Bildschirm dieses Geräts. Auf deinen eigenen PC bekommt es dadurch keinen Zugriff.") {
	case askBusy:
		return no("busy")
	case askNo:
		return no("denied")
	}
	b, _ := json.Marshal(map[string]any{"n": cleanName(h.Name), "h": ip, "p": h.Port})
	if err := launchApp("--helfen=" + base64.RawURLEncoding.EncodeToString(b)); err != nil {
		log.Printf("Hilfeanfrage: %v", err)
		return no("RemoteLink konnte am anderen PC nicht geöffnet werden.")
	}
	return c.writeJSON(map[string]any{"ok": true})
}
