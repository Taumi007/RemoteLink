//go:build !mini

package main

import (
	"testing"
	"time"
)

// Ein Encoder, der hold Bilder zurückhält und je Bild slow braucht
type fakeEnc struct {
	in   []int64
	at   []time.Time
	hold int
	slow time.Duration
}

func (f *fakeEnc) ready() bool { return len(f.in) > f.hold && !time.Now().Before(f.at[0]) }
func (f *fakeEnc) next() (encPacket, error) {
	if !f.ready() {
		return encPacket{}, nil
	}
	n := f.in[0]
	f.in, f.at = f.in[1:], f.at[1:]
	return encPacket{data: []byte{byte(n)}, n: n}, nil
}
func (f *fakeEnc) more(until time.Time) (bool, error) {
	for !f.ready() {
		if time.Now().After(until) {
			return false, nil
		}
		time.Sleep(200 * time.Microsecond)
	}
	return true, nil
}

func TestEncoderLag(t *testing.T) {
	feed := func(q *encQueue, f *fakeEnc, n int64, wait time.Duration) (out []int64) {
		f.in, f.at = append(f.in, n), append(f.at, time.Now().Add(f.slow))
		if err := q.gather(n, time.Now().Add(wait), f.next, f.more); err != nil {
			t.Fatal(err)
		}
		for b, _ := q.pop(); b != nil; b, _ = q.pop() {
			out = append(out, int64(b[0]))
		}
		return
	}
	// Das erste Bild braucht zu lange: Beim nächsten kommen beide, danach ist wieder jedes sofort da
	q, f := &encQueue{}, &fakeEnc{slow: 60 * time.Millisecond}
	if l := feed(q, f, 0, 20*time.Millisecond); len(l) != 0 {
		t.Fatal(l)
	}
	f.slow = 2 * time.Millisecond
	if l := feed(q, f, 1, 100*time.Millisecond); len(l) != 2 || q.got != 1 {
		t.Fatal("holt nicht auf: ", l)
	}
	for n := int64(2); n < 10; n++ {
		if l := feed(q, f, n, 100*time.Millisecond); len(l) != 1 || l[0] != n {
			t.Fatal(n, l)
		}
	}
	// Hält er grundsätzlich eines zurück, wird nach ein paar Versuchen nicht mehr gewartet
	q, f = &encQueue{}, &fakeEnc{hold: 1}
	feed(q, f, 0, 5*time.Millisecond)
	for n := int64(1); n < 30; n++ {
		at := time.Now()
		if l := feed(q, f, n, 100*time.Millisecond); len(l) != 1 || l[0] != n-1 {
			t.Fatal(n, l)
		}
		if n > 10 && time.Since(at) > 15*time.Millisecond {
			t.Fatal("wartet immer noch", time.Since(at))
		}
	}
	// Gibt er das Bild später doch gleich her, holt er von selbst auf
	f.hold = 0
	if l := feed(q, f, 30, 100*time.Millisecond); len(l) != 2 || q.got != 30 {
		t.Fatal(l)
	}
}
