package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"net"
	"path/filepath"
	"testing"
	"time"
)

type logInput struct {
	Input
	n, freed int
}

func (l *logInput) Key(uint32, bool) { l.n++ }
func (l *logInput) ReleaseAll()      { l.freed++ }

func pipeConn(t *testing.T) (*frameConn, *frameConn) {
	a, b := net.Pipe()
	t.Cleanup(func() { a.Close(); b.Close() })
	return &frameConn{Conn: a, r: bufio.NewReader(a)}, &frameConn{Conn: b, r: bufio.NewReader(b)}
}

func await(t *testing.T, c *frameConn, ev string, ok func(map[string]any) bool) map[string]any {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		b, err := c.readFrame(1 << 20)
		if err != nil {
			t.Fatalf("%s kam nicht: %v", ev, err)
		}
		if len(b) == 0 || b[0] != '{' {
			continue
		}
		var m map[string]any
		json.Unmarshal(b, &m)
		if m["ev"] == ev && (ok == nil || ok(m)) {
			return m
		}
	}
}

func testPeople(cfg Config) (*people, chan string) {
	started := make(chan string, 9)
	p := newPeople(&cfg, nil)
	p.start = func(a ...string) error { started <- a[0]; return nil }
	remoteTouch.Store(0)
	return p, started
}

func TestGate(t *testing.T) {
	r := newRights(true)
	in := &logInput{}
	g := newGate(r, func() Input { return in })
	g.Key(1, true)
	if !touched() || in.n != 1 {
		t.Fatal("Taste kam nicht an")
	}
	r.setControl(false)
	if in.freed != 1 {
		t.Fatal("gehaltene Tasten werden beim Entzug nicht losgelassen")
	}
	g.Key(1, true)
	if in.n != 1 {
		t.Fatal("ohne Recht darf nichts ankommen")
	}
	r.setControl(true)
	if g.Key(1, true); in.n != 2 {
		t.Fatal("nach dem Erlauben muss es weitergehen")
	}
	g.ReleaseAll()
	g.Key(1, true)
	newGate(nil, func() Input { return in }).Key(1, true)
	if in.n != 2 || len(r.gates) != 0 {
		t.Fatal("nach dem Ende oder ohne Rechte darf nichts ankommen")
	}
}

func TestPeople(t *testing.T) {
	p, started := testPeople(Config{})
	here, app := pipeConn(t)
	go p.servePanel(here)
	await(t, app, "people", func(m map[string]any) bool { return m["show"] == false })

	scr, _ := net.Pipe()
	files, filesEnd := net.Pipe()
	ctl, far := pipeConn(t)
	v, leave := p.enter("10.0.0.5", "Laptop", "", "control", ctl, true)
	p.enter("10.0.0.5", "Laptop", "", "screen", scr, true)
	p.enter("10.0.0.5", "Laptop", "", "files", files, true)
	defer ctl.startQueue(64)()
	defer p.listen(v, ctl)()
	m := await(t, app, "people", func(m map[string]any) bool { return len(m["list"].([]any)) == 1 })
	if m["show"] != false { // mit Passwort angemeldet: kein Fenster
		t.Fatal(m)
	}
	id := m["list"].([]any)[0].(map[string]any)["id"]

	// Rechte: einschränken geht immer, erweitern nicht durch den Besuch selbst
	app.writeJSON(map[string]any{"op": "rights", "id": id, "control": false, "files": false, "clip": true})
	m = await(t, far, "rights", nil)
	if m["control"] != false || m["files"] != false || m["clip"] != true || !v.rights.look() {
		t.Fatal(m)
	}
	filesEnd.SetReadDeadline(time.Now().Add(time.Second))
	var ne net.Error
	if _, err := filesEnd.Read(make([]byte, 1)); err == nil || errors.As(err, &ne) && ne.Timeout() {
		t.Fatal("Dateikanal bleibt offen")
	}
	touch()
	app.writeJSON(map[string]any{"op": "rights", "id": id, "control": true, "files": true, "clip": true})
	await(t, app, "error", nil)
	if !v.rights.look() {
		t.Fatal("aus der Ferne erweitert")
	}
	remoteTouch.Store(0)
	app.writeJSON(map[string]any{"op": "rights", "id": id, "control": true, "files": true, "clip": true})
	await(t, far, "rights", func(m map[string]any) bool { return m["control"] == true })

	// Chat in beide Richtungen
	p.chatFrom(v, "Hallo")
	if m = await(t, app, "chat", nil); m["text"] != "Hallo" || m["here"] != false {
		t.Fatal(m)
	}
	await(t, far, "chat", nil)
	app.writeJSON(map[string]any{"op": "chat", "id": id, "text": "Servus"})
	if m = await(t, far, "chat", nil); m["text"] != "Servus" || m["here"] != true {
		t.Fatal(m)
	}

	// Sprechen: erst nach dem Annehmen fließt Ton
	vo, voFar := pipeConn(t)
	if p.serveTalk(vo, v, voiceKind, voiceMax) == nil {
		t.Fatal("Ton ohne Gespräch")
	}
	p.callFrom(v, true)
	await(t, app, "people", func(m map[string]any) bool { return m["list"].([]any)[0].(map[string]any)["call"] == "in" })
	app.writeJSON(map[string]any{"op": "call", "id": id, "on": true})
	await(t, far, "call", func(m map[string]any) bool { return m["state"] == "on" })
	go p.serveTalk(vo, v, voiceKind, voiceMax)
	voFar.writeFrame([]byte{9, 8, 7})
	app.SetReadDeadline(time.Now().Add(3 * time.Second))
	var b []byte
	for len(b) == 0 || b[0] != 1 {
		var err error
		if b, err = app.readFrame(1 << 20); err != nil {
			t.Fatal(err)
		}
	}
	if string(b[5:]) != "\x09\x08\x07" {
		t.Fatal(b)
	}
	b[7] = 1
	app.writeFrame(b)
	voFar.SetReadDeadline(time.Now().Add(3 * time.Second))
	if g, err := voFar.readFrame(99); err != nil || string(g) != "\x09\x08\x01" {
		t.Fatal(g, err)
	}

	// Aufnahme absprechen, und die Frage, ob jemand davor sitzt
	p.recFrom(v, json.RawMessage(`{"k":"ask"}`))
	if m = await(t, app, "rec", nil); m["rec"].(map[string]any)["k"] != "ask" {
		t.Fatal(m)
	}
	app.writeJSON(map[string]any{"op": "rec", "id": id, "rec": map[string]any{"k": "yes"}})
	if m = await(t, far, "rec", nil); m["rec"].(map[string]any)["k"] != "yes" {
		t.Fatal(m)
	}
	for _, far := range []bool{true, false} {
		if remoteTouch.Store(0); far {
			touch()
		}
		app.writeJSON(map[string]any{"op": "gate", "n": 5})
		if m = await(t, app, "gate", nil); m["ok"] == far || m["n"] != 5.0 {
			t.Fatal(m)
		}
	}

	// Beenden mit Sperre
	app.writeJSON(map[string]any{"op": "end", "id": id, "minutes": 10})
	if m = await(t, far, "ended", nil); m["hard"] != true {
		t.Fatal(m)
	}
	if d := p.barred("10.0.0.5", true); d < 9*time.Minute || p.barred("10.0.0.6", true) != 0 {
		t.Fatal("Sperre fehlt")
	}
	leave()
	app.writeJSON(map[string]any{"op": "unbar", "host": "10.0.0.5"})
	await(t, app, "people", func(m map[string]any) bool { return len(m["bars"].([]any)) == 0 && len(m["list"].([]any)) == 0 })
	if p.barred("10.0.0.5", true) != 0 {
		t.Fatal("Sperre bleibt")
	}
	if len(started) != 0 {
		t.Fatal("App läuft schon und wird trotzdem gestartet")
	}
}

func TestPeopleGuest(t *testing.T) {
	p, started := testPeople(Config{})
	dropped := make(chan string, 1)
	p.drop = func(s string) { dropped <- s }
	a, _ := net.Pipe()
	v, _ := p.enter("10.0.0.5", "", "abc", "screen", a, false)
	select {
	case s := <-started:
		if s != "--panel" {
			t.Fatal(s)
		}
	case <-time.After(time.Second):
		t.Fatal("bei einer Sitzung ohne Passwort muss das Fenster erscheinen")
	}
	if !v.rights.look() {
		t.Fatal("Einladung zum Zusehen")
	}
	p.endAll()
	if <-dropped != "abc" {
		t.Fatal("Erlaubnis bleibt gültig")
	}
	// Ältere Apps verbinden sich selbst neu und bleiben draußen, neue nur ganz kurz
	if d := p.barred("10.0.0.5", true); d > 6*time.Second || d <= 0 {
		t.Fatal(d)
	}
	p.barred("10.0.0.5", false)
	if p.barred("10.0.0.5", true) < 30*time.Second {
		t.Fatal("Frist verlängert sich nicht")
	}
}

func TestLimitSurvivesReconnect(t *testing.T) {
	p, _ := testPeople(Config{})
	a, _ := net.Pipe()
	v, leave := p.enter("10.0.0.5", "", "", "screen", a, true)
	p.mu.Lock()
	p.limit(v, false, false, false)
	p.mu.Unlock()
	leave()
	if w, _ := p.enter("10.0.0.5", "", "", "screen", a, true); w != v || !w.rights.look() {
		t.Fatal("Neuverbinden hebt die Einschränkung auf")
	}
	p2, _ := testPeople(Config{ViewOnly: true})
	w, _ := p2.enter("10.0.0.5", "", "", "screen", a, false)
	if p2.limit(w, true, false, false) == nil {
		t.Fatal("PC erlaubt nur Zusehen")
	}
}

func TestDrawPlace(t *testing.T) {
	ms := []Monitor{{"A", 0, 0, 1000, 500, true}, {"B", 1000, 0, 1000, 1000, false}}
	d := drawing{Mon: "*", Pts: [][2]int{{7500, 5000}, {10000, 10000}}}
	m, ok := d.place(ms)
	if !ok || m.ID != "B" || d.Pts[0] != [2]int{5000, 5000} || d.Pts[1] != [2]int{10000, 10000} {
		t.Fatal(m, d.Pts)
	}
	d = drawing{Mon: "weg", Pts: [][2]int{{1, 2}}}
	if m, _ = d.place(ms); m.ID != "A" || d.Pts[0] != [2]int{1, 2} {
		t.Fatal(m, d.Pts)
	}
}

func TestGrantOverRestart(t *testing.T) {
	f := filepath.Join(t.TempDir(), "neustart.json")
	g := grants{m: map[string]*grant{}}
	id, key := g.invite(time.Hour, true)
	if _, ok := g.claim(id, "10.0.0.5"); !ok {
		t.Fatal()
	}
	if err := g.keep(id, "10.0.0.5", f); err != nil {
		t.Fatal(err)
	}
	n := grants{m: map[string]*grant{}}
	n.restore(f)
	if string(n.key(id, "10.0.0.5")) != string(key) || n.key(id, "10.0.0.6") != nil {
		t.Fatal("Sitzung überlebt den Neustart nicht oder gilt für andere Geräte")
	}
	if view, ok := n.claim(id, "10.0.0.5"); !view || !ok {
		t.Fatal("Zusehen ging verloren")
	}
	again := grants{m: map[string]*grant{}}
	if again.restore(f); len(again.m) != 0 {
		t.Fatal("Datei gilt nur einmal")
	}
}
