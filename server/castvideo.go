package main

// Video für Fernseher: Die App auf diesem PC nimmt Bild und Ton auf und liefert fertige
// H.264/Opus-Stücke über 127.0.0.1 ("cast-source"). Der Server verteilt sie an die Fernseher.
// Ist keine App da (Mini-Server, niemand angemeldet, PC gesperrt), läuft es wie bisher über RFB.

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"
)

type castOpts struct {
	Audio   int  `json:"audio"`  // 0 aus, 1 Fernseher, 2 Fernseher und PC stumm
	FPS     int  `json:"fps"`    // 25..60
	Height  int  `json:"height"` // 720..2160
	Kbit    int  `json:"kbit"`
	Speaker bool `json:"speaker"` // Ton geht an einen Lautsprecher statt an den Fernseher
	Wide    bool `json:"wide"`    // PC so lange auf 16:9 umstellen
	Wav     bool `json:"wav"`     // unkomprimiert: Sonos puffert dann nur Bruchteile einer Sekunde
}

func (o castOpts) clean() castOpts {
	lim := func(v, def, lo, hi int) int {
		if v == 0 {
			return def
		}
		if v < lo {
			return lo
		}
		if v > hi {
			return hi
		}
		return v
	}
	return castOpts{Audio: lim(o.Audio, 0, 0, 2), FPS: lim(o.FPS, 30, 10, 60), Height: lim(o.Height, 1080, 360, 2160), Kbit: lim(o.Kbit, 8000, 500, 50000), Speaker: o.Speaker, Wide: o.Wide, Wav: o.Wav && o.Speaker}
}

const (
	msgConfig = 1
	msgVideo  = 2
	msgAudio  = 3
	msgFailed = 4
	msgPause  = 5 // PC gesperrt: Aufnahme zeigt nichts Brauchbares
	msgResume = 6
	msgInfo   = 7 // Messwerte der Aufnahme
	msgMP3    = 8 // Ton für Lautsprecher: MP3 oder, wenn gewünscht, PCM (16 Bit, stereo, 48 kHz)

	closeSwitch = 4002 // Seite soll sich sofort neu verbinden

	subQueue = 240 // Stücke; rund zwei Sekunden
)

const (
	subVideo = iota // Bild ohne Ton
	subBoth
	subMP3
)

type castSub struct {
	ch      chan []byte
	needKey bool
	kind    int
}

type castStream struct {
	id     byte
	mon    string
	opts   castOpts
	config []byte
	subs   map[*castSub]bool
	slow   time.Time
	small  time.Time
	info   json.RawMessage
}

type videoHub struct {
	mu      sync.Mutex
	src     *frameConn
	changed chan struct{} // wird bei jeder Änderung an src geschlossen und ersetzt
	paused  bool
	streams map[byte]*castStream
	next    byte
	launch  time.Time
	reason  string           // warum es kein Video gibt
	plain   map[*wsConn]bool // Fernseher, die nur wegen einer Sperre ohne Video laufen
}

func newVideoHub() *videoHub {
	return &videoHub{changed: make(chan struct{}), streams: map[byte]*castStream{}, plain: map[*wsConn]bool{}}
}

func (h *videoHub) signal() { close(h.changed); h.changed = make(chan struct{}) }

// serveSource bedient die App, die Bild und Ton liefert. Eine neue löst die alte ab.
func (h *videoHub) serveSource(c *frameConn) error {
	h.mu.Lock()
	old := h.src
	h.dropStreams()
	h.src, h.paused = c, false
	h.signal()
	h.mu.Unlock()
	if old != nil {
		old.Close()
	}
	log.Print("Videoquelle bereit")
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.src == c {
			h.src = nil
			h.dropStreams()
			h.signal()
		}
	}()
	for {
		b, err := c.readFrame(maxFrame)
		if err != nil {
			return err
		}
		if len(b) < 3 {
			return errors.New("ungültige Videodaten")
		}
		h.mu.Lock()
		if h.src != c {
			h.mu.Unlock()
			return nil
		}
		h.incoming(b)
		h.mu.Unlock()
	}
}

func (h *videoHub) dropStreams() {
	for id, s := range h.streams {
		h.endStream(id, s)
	}
}

func (h *videoHub) endStream(id byte, s *castStream) {
	delete(h.streams, id)
	for sub := range s.subs {
		close(sub.ch)
	}
	s.subs = nil
}

func (h *videoHub) incoming(b []byte) {
	switch b[0] {
	case msgPause:
		h.paused = true
		h.dropStreams()
		return
	case msgResume:
		h.paused = false
		for w := range h.plain {
			go w.closeWith(closeSwitch)
		}
		h.plain = map[*wsConn]bool{}
		return
	}
	s := h.streams[b[1]]
	if s == nil {
		return
	}
	key := b[2]&1 != 0
	out := append([]byte{b[0], b[2]}, b[3:]...)
	switch b[0] {
	case msgFailed:
		log.Printf("Video: %.200s", b[3:])
		h.reason = fmt.Sprintf("%.200s", b[3:])
		h.endStream(b[1], s)
		h.tell("stop", s)
		return
	case msgInfo:
		if json.Valid(b[3:]) {
			s.info = append(json.RawMessage(nil), b[3:]...)
		}
		return
	case msgConfig:
		s.config = out
		for sub := range s.subs {
			sub.needKey = true
		}
	}
	for sub := range s.subs {
		if (b[0] == msgMP3) != (sub.kind == subMP3) || b[0] == msgAudio && sub.kind != subBoth || b[0] == msgVideo && sub.needKey && !key {
			continue
		}
		if b[0] == msgVideo {
			sub.needKey = false
		}
		select {
		case sub.ch <- out:
		default:
			// Fernseher kommt nicht nach: Rückstand verwerfen, neu aufsetzen, Datenrate senken
			for n := len(sub.ch); n > 0; n-- {
				select {
				case <-sub.ch:
				default:
				}
			}
			if sub.kind == subMP3 {
				continue
			}
			sub.ch <- s.config
			sub.needKey = true
			if time.Since(s.slow) > 3*time.Second {
				s.slow = time.Now()
				h.tell("slower", s)
			}
			h.tell("key", s)
		}
	}
}

// tell schickt der Quelle einen Befehl. Der Versand läuft nebenher, weil h.mu gehalten wird.
func (h *videoHub) tell(cmd string, s *castStream) {
	src := h.src
	if src == nil {
		return
	}
	m := map[string]any{"cmd": cmd, "stream": s.id}
	if cmd == "start" {
		m["opts"] = s.opts
		for _, x := range listMonitors() {
			if x.ID == s.mon || s.mon == "" && x.Primary {
				m["monitor"] = x
			}
		}
	}
	b, _ := json.Marshal(m)
	src.queue(b)
}

// source wartet auf eine Videoquelle und startet dafür notfalls die App.
func (h *videoHub) source(wait time.Duration) bool {
	end := time.Now().Add(wait)
	for {
		h.mu.Lock()
		if h.src != nil || h.paused {
			ok := h.src != nil && !h.paused
			h.mu.Unlock()
			return ok
		}
		ch := h.changed
		start := time.Since(h.launch) > wait
		if start {
			h.launch = time.Now()
		}
		h.mu.Unlock()
		if start {
			if err := launchApp("--cast-source"); err != nil {
				log.Printf("Video nicht möglich: %v", err)
				h.mu.Lock()
				h.reason = err.Error()
				h.mu.Unlock()
				return false
			}
		}
		select {
		case <-ch:
		case <-time.After(time.Until(end)):
			h.mu.Lock()
			h.reason = "Die App RemoteLink startet dort nicht"
			h.mu.Unlock()
			return false
		}
	}
}

func (h *videoHub) subscribe(mon string, o castOpts, kind int) (*castStream, *castSub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.src == nil || h.paused {
		return nil, nil
	}
	sub := &castSub{ch: make(chan []byte, subQueue), needKey: true, kind: kind}
	for _, s := range h.streams {
		if s.mon == mon && s.opts == o {
			s.subs[sub] = true
			if s.config != nil && kind != subMP3 {
				sub.ch <- s.config
				h.tell("key", s)
			}
			return s, sub
		}
	}
	for i := 0; ; i++ {
		h.next++
		if h.next != 0 && h.streams[h.next] == nil {
			break
		}
		if i > 255 {
			return nil, nil
		}
	}
	s := &castStream{id: h.next, mon: mon, opts: o, subs: map[*castSub]bool{sub: true}}
	h.streams[s.id] = s
	h.tell("start", s)
	return s, sub
}

func (h *videoHub) unsubscribe(s *castStream, sub *castSub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s.subs == nil {
		return
	}
	delete(s.subs, sub)
	if len(s.subs) == 0 {
		delete(h.streams, s.id)
		h.tell("stop", s)
	}
}

// serveVideo liefert false, wenn kein Video zustande kam und RFB einspringen soll.
func (h *videoHub) serveVideo(w *wsConn, t *ticket, audio bool, wait time.Duration) bool {
	if !h.source(wait) {
		return false
	}
	kind := subVideo
	if audio && !t.opts.Speaker {
		kind = subBoth
	}
	s, sub := h.subscribe(t.monitor, t.opts, kind)
	if s == nil {
		return false
	}
	defer h.unsubscribe(s, sub)
	var first []byte
	select {
	case first = <-sub.ch:
	case <-time.After(10 * time.Second):
		log.Print("Video: Aufnahme startet nicht")
	}
	if first == nil {
		return false
	}
	w.writeMsg(1, []byte("video"))
	t.setMode("video")
	t.smu.Lock()
	t.stream, t.drops, t.bad, t.since = s, 0, 0, time.Now()
	t.smu.Unlock()
	go func() { // Rückmeldungen des Fernsehers; endet mit der Verbindung
		defer w.Close()
		for {
			b, err := w.readMsg(4 << 10)
			if err != nil {
				return
			}
			var st struct {
				castStats
				Key bool `json:"key"` // Bitte um ein Schlüsselbild (Google Cast, AirPlay)
			}
			if json.Unmarshal(b, &st) == nil {
				if st.Key {
					h.tell("key", s)
					continue
				}
				if t.setStats(st.castStats) {
					h.shrink(s)
				}
			}
		}
	}()
	for b := first; ; {
		if w.writeMsg(2, b) != nil {
			return true
		}
		var ok bool
		select {
		case b, ok = <-sub.ch:
			if !ok {
				w.closeWith(closeSwitch)
				return true
			}
		case <-time.After(15 * time.Second): // Quelle hängt
			w.closeWith(closeSwitch)
			return true
		}
	}
}

type castStats struct {
	W       int  `json:"w"`
	H       int  `json:"h"`
	FPS     int  `json:"fps"`
	Dropped int  `json:"dropped"`
	Delay   int  `json:"delay"` // Millisekunden Puffer
	Muted   bool `json:"muted"`
}

// shrink bittet die Quelle um ein kleineres Bild, höchstens alle zwölf Sekunden.
func (h *videoHub) shrink(s *castStream) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s.subs != nil && time.Since(s.small) > 12*time.Second {
		s.small = time.Now()
		log.Print("Fernseher kommt nicht mit, Bild wird verkleinert")
		h.tell("smaller", s)
	}
}

func (t *ticket) setMode(m string) {
	t.smu.Lock()
	defer t.smu.Unlock()
	t.mode, t.stats, t.stream = m, nil, nil
}

func (h *videoHub) status(t *ticket) map[string]any {
	t.smu.Lock()
	defer t.smu.Unlock()
	out := map[string]any{"mode": t.mode}
	if t.stats != nil {
		out["tv"] = *t.stats
	}
	if t.stream != nil {
		h.mu.Lock()
		if t.stream.info != nil {
			out["pc"] = t.stream.info
		}
		h.mu.Unlock()
	}
	return out
}

// setStats merkt sich die Messwerte und meldet true, wenn der Fernseher dauerhaft nicht mitkommt.
func (t *ticket) setStats(s castStats) bool {
	t.smu.Lock()
	defer t.smu.Unlock()
	if t.stats == nil || t.stats.Muted != s.Muted || t.stats.W != s.W {
		log.Printf("Fernseher zeigt Video: %+v", s)
	}
	t.stats = &s
	lost := s.Dropped - t.drops
	t.drops = s.Dropped
	if time.Since(t.since) < 5*time.Second { // Anlauf
		return false
	}
	if want := t.opts.FPS; lost*4 > want || s.FPS*10 < want*6 {
		t.bad++
	} else if t.bad > 0 {
		t.bad--
	}
	if t.bad >= 5 {
		t.bad = 0
		return true
	}
	return false
}
