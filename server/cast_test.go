package main

import (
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
