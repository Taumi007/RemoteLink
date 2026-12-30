package main

import (
	"net"
	"testing"
	"time"
)

func TestTickets(t *testing.T) {
	h := newCastHub()
	k, err := h.create(2, "A", castOpts{})
	if err != nil || len(k) != 2 || k[0] == k[1] || len(k[0]) != 43 {
		t.Fatal(k, err)
	}
	a := &wsConn{}
	if m, ok := h.claim(k[0], "10.0.0.1", a); !ok || m.monitor != "A" {
		t.Fatal("erstes Gerät muss dürfen")
	}
	if _, ok := h.claim(k[0], "10.0.0.2", &wsConn{}); ok {
		t.Fatal("zweites Gerät darf nicht")
	}
	h.release(k[0], a)
	if _, ok := h.claim(k[0], "10.0.0.2", &wsConn{}); ok {
		t.Fatal("auch in der Pause nur das erste Gerät")
	}
	h.m[k[0]].expires = time.Now().Add(-time.Second)
	if _, ok := h.claim(k[0], "10.0.0.1", a); ok {
		t.Fatal("abgelaufen")
	}
	h.stop(k[1:])
	if _, ok := h.claim(k[1], "10.0.0.1", a); ok {
		t.Fatal("beendet")
	}
	if _, err := h.create(maxTickets+1, "", castOpts{}); err == nil {
		t.Fatal("Obergrenze")
	}
}

func TestSpeakerTicket(t *testing.T) {
	h := newCastHub()
	if _, err := h.createAudio(net.ParseIP("8.8.8.8"), "", castOpts{}); err == nil {
		t.Fatal("fremde Adresse")
	}
	k, err := h.createAudio(net.ParseIP("10.0.0.9"), "", castOpts{})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := h.claim(k, "10.0.0.9", &wsConn{}); ok {
		t.Fatal("Ton-Ticket darf kein Bild liefern")
	}
}

func TestGrants(t *testing.T) {
	g := grants{m: map[string]*grant{}}
	id, key := g.add()
	if len(key) != 32 || string(g.key(id, "10.0.0.1")) != string(key) || g.key("x", "10.0.0.1") != nil {
		t.Fatal("Schlüssel")
	}
	done := g.use(id, func() {})
	g.m[id].last = time.Now().Add(-time.Hour)
	if g.key(id, "10.0.0.1") == nil {
		t.Fatal("offene Verbindung hält die Sitzung")
	}
	done()
	g.m[id].last = time.Now().Add(-time.Hour)
	if g.key(id, "10.0.0.1") != nil {
		t.Fatal("abgelaufen")
	}
	id, _ = g.add()
	g.use(id, func() {})
	g.m[id].created = time.Now().Add(-13 * time.Hour)
	if g.key(id, "10.0.0.1") != nil {
		t.Fatal("Höchstdauer")
	}
}

func TestInvite(t *testing.T) {
	g := grants{m: map[string]*grant{}}
	id, _ := g.invite(time.Hour, true)
	g.m[id].last = time.Now().Add(-30 * time.Minute)
	if g.key(id, "10.0.0.2") == nil {
		t.Fatal("unbenutzte Einladung gilt bis zum Ablauf")
	}
	if v, ok := g.claim(id, "10.0.0.2"); !v || !ok {
		t.Fatal("erstes Gerät, nur zusehen")
	}
	if g.key(id, "10.0.0.3") != nil {
		t.Fatal("zweites Gerät")
	}
	if _, ok := g.claim(id, "10.0.0.3"); ok {
		t.Fatal("zweites Gerät gleichzeitig")
	}
	closed := make(chan bool, 1)
	g.use(id, func() { closed <- true })
	other, _ := g.add()
	if g.revoke() != 1 || g.key(id, "10.0.0.2") != nil || g.key(other, "10.0.0.2") == nil {
		t.Fatal("zurückziehen")
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("Verbindung nicht getrennt")
	}
	id, _ = g.invite(time.Hour, false)
	g.m[id].invite = time.Now().Add(-time.Second)
	if g.key(id, "10.0.0.2") != nil {
		t.Fatal("abgelaufen")
	}
}

func TestStatsShrink(t *testing.T) {
	k := &ticket{opts: castOpts{}.clean(), since: time.Now().Add(-time.Minute)}
	for i := 0; i < 20; i++ {
		if k.setStats(castStats{FPS: 29, Dropped: i}) {
			t.Fatal("läuft doch gut")
		}
	}
	n := 0
	for i := 0; i < 10; i++ {
		if k.setStats(castStats{FPS: 9, Dropped: 20}) {
			n++
		}
	}
	if n != 2 {
		t.Fatal(n)
	}
}
