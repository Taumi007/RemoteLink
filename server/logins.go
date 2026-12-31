package main

// Auf Wunsch: Protokoll, wer sich wann verbunden hat, dazu eine kurze Meldung am Bildschirm.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type loginEntry struct {
	At   int64  `json:"at"` // Unixzeit
	What string `json:"what"`
	Host string `json:"host"`
	Name string `json:"name,omitempty"`
	N    int    `json:"n,omitempty"` // Dauer in Sekunden oder Anzahl
}

type loginPeer struct {
	n       int
	since   time.Time
	name    string
	closing *time.Timer
}

type loginBook struct {
	mu    sync.Mutex
	on    bool
	file  string
	list  []loginEntry
	peers map[string]*loginPeer
	tell  func(string)
	grace time.Duration // so lange zählt ein Neuverbinden noch zur selben Sitzung
}

const bookMax = 300

func newBook(on bool, dir string) *loginBook {
	b := &loginBook{on: on, file: filepath.Join(dir, "anmeldungen.json"), peers: map[string]*loginPeer{}, tell: notice, grace: time.Minute}
	if d, err := os.ReadFile(b.file); err == nil {
		json.Unmarshal(d, &b.list)
	}
	return b
}

func (b *loginBook) add(what, host, name string, n int) {
	if !b.on {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.put(loginEntry{time.Now().Unix(), what, host, name, n})
}

func (b *loginBook) put(e loginEntry) {
	if k := len(b.list) - 1; k >= 0 && e.What == "falsch" && b.list[k].What == "falsch" && b.list[k].Host == e.Host {
		b.list[k].At, b.list[k].N = e.At, e.N
	} else {
		b.list = append(b.list, e)
	}
	if len(b.list) > bookMax {
		b.list = append([]loginEntry(nil), b.list[len(b.list)-bookMax:]...)
	}
	if d, err := json.Marshal(b.list); err == nil {
		writeSafe(b.file, d)
	}
}

func who(host, name string) string {
	if name == "" {
		return host
	}
	return name + " (" + host + ")"
}

// enter zählt alle Kanäle eines Geräts als eine Sitzung. Die Rückgabe meldet den Kanal wieder ab.
func (b *loginBook) enter(host, name string) func() {
	if !b.on {
		return func() {}
	}
	name = cleanName(name)
	b.mu.Lock()
	defer b.mu.Unlock()
	p := b.peers[host]
	if p == nil {
		p = &loginPeer{since: time.Now(), name: name}
		b.peers[host] = p
		b.put(loginEntry{time.Now().Unix(), "an", host, name, 0})
		b.tell("Verbunden: " + who(host, name))
	}
	if p.closing != nil {
		p.closing.Stop()
		p.closing = nil
	}
	p.n++
	var once sync.Once
	return func() {
		once.Do(func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			if p.n--; p.n > 0 {
				return
			}
			end := time.Now()
			p.closing = time.AfterFunc(b.grace, func() {
				b.mu.Lock()
				defer b.mu.Unlock()
				if p.n == 0 && b.peers[host] == p {
					delete(b.peers, host)
					b.put(loginEntry{end.Unix(), "ab", host, p.name, int(end.Sub(p.since).Seconds())})
				}
			})
		})
	}
}

// wrong meldet falsche Passwörter; am Bildschirm erst, wenn es nach Raten aussieht.
func (b *loginBook) wrong(host string, fails int) {
	b.add("falsch", host, "", fails)
	if b.on && (fails == 5 || fails > 5 && fails%10 == 0) {
		b.tell(fmt.Sprintf("Achtung: %d falsche Passwörter von %s", fails, host))
	}
}

func (b *loginBook) entries() []loginEntry {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]loginEntry{}, b.list...)
}
