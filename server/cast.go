package main

// Bildschirm auf einem Fernseher zeigen: Der Fernseher lädt eine Webseite direkt von diesem PC
// (gleicher Port, unverschlüsseltes HTTP, weil er unser Zertifikat nicht prüfen kann).
//
// Zugang gibt es nur mit einem Ticket. Es ist zufällig, gilt nur zum Zuschauen, verfällt ungenutzt
// nach zwei Minuten und bindet sich an das erste Gerät, das es benutzt. Ein kopierter Link ist
// für andere Geräte damit wertlos. Ohne Ticket (/cast/ask) wird der Benutzer am PC gefragt.

import (
	"bufio"
	"crypto/rand"
	"crypto/sha1"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode"
)

//go:embed cast/page.html
var castPage []byte

//go:embed cast/cast.js
var castJS []byte

const (
	ticketUnused = 2 * time.Minute  // bis zur ersten Benutzung
	ticketLink   = 15 * time.Minute // dasselbe für einen von Hand weitergegebenen Link
	ticketIdle   = 5 * time.Minute  // Pause zwischen zwei Verbindungen (WLAN-Aussetzer, Neuladen)
	maxTickets   = 32

	closeEnded  = 4000
	closeDenied = 4001
)

type ticket struct {
	monitor string
	ip      string // leer = noch nicht benutzt
	expires time.Time
	conn    *wsConn
	opts    castOpts
	noVideo bool // auf diesem Fernseher gescheitert
	fails   int
	smu     sync.Mutex
	stats   *castStats
	mode    string // "video" oder Grund für Einzelbilder
	stream  *castStream
	drops   int
	bad     int
	since   time.Time
	speaker bool // Ton-Ticket für einen Lautsprecher
	done    chan struct{}
}

type castHub struct {
	mu     sync.Mutex
	m      map[string]*ticket
	asking bool
	video  *videoHub
	noAsk  map[string]time.Time // abgelehnt: eine Weile nicht mehr fragen
}

func newCastHub() *castHub {
	return &castHub{m: map[string]*ticket{}, noAsk: map[string]time.Time{}, video: newVideoHub()}
}

func (h *castHub) sweep() {
	now := time.Now()
	for k, t := range h.m {
		if t.conn == nil && now.After(t.expires) {
			delete(h.m, k)
		}
	}
	for k, u := range h.noAsk {
		if now.After(u) {
			delete(h.noAsk, k)
		}
	}
}

func (h *castHub) create(n int, monitor string, o castOpts) ([]string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sweep()
	if n < 1 || len(h.m)+n > maxTickets {
		return nil, errors.New("Zu viele Übertragungen gleichzeitig.")
	}
	var out []string
	for i := 0; i < n; i++ {
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			return nil, err
		}
		k := base64.RawURLEncoding.EncodeToString(b)
		h.m[k] = &ticket{monitor: monitor, opts: o.clean(), done: make(chan struct{}), expires: time.Now().Add(ticketUnused)}
		out = append(out, k)
	}
	return out, nil
}

func (h *castHub) stop(keys []string) {
	for _, k := range keys {
		h.mu.Lock()
		t := h.m[k]
		delete(h.m, k)
		h.mu.Unlock()
		if t != nil {
			close(t.done)
		}
		if t != nil && t.conn != nil {
			t.conn.closeWith(closeEnded)
		}
	}
}

// claim bindet das Ticket an ip. Dasselbe Gerät darf sich neu verbinden und löst die alte Verbindung ab.
func (h *castHub) claim(key, ip string, c *wsConn) (*ticket, bool) {
	h.mu.Lock()
	h.sweep()
	t := h.m[key]
	if t == nil || t.speaker || (t.ip != "" && t.ip != ip) {
		h.mu.Unlock()
		return nil, false
	}
	old := t.conn
	t.ip, t.conn = ip, c
	h.mu.Unlock()
	if old != nil {
		old.Close()
	}
	return t, true
}

func (h *castHub) release(key string, c *wsConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if t := h.m[key]; t != nil && t.conn == c {
		t.conn, t.expires = nil, time.Now().Add(ticketIdle)
	}
}

const (
	askYes = iota
	askNo
	askBusy
)

func cleanName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsPrint(r) {
			return r
		}
		return -1
	}, name)
	if r := []rune(name); len(r) > 40 {
		name = string(r[:40])
	}
	return name
}

// ask fragt den Benutzer am PC, immer nur eine Frage gleichzeitig.
func (h *castHub) ask(name, ip, text string) int {
	h.mu.Lock()
	h.sweep()
	if _, no := h.noAsk[ip]; no || h.asking || len(h.noAsk) > 1000 {
		h.mu.Unlock()
		return askBusy
	}
	h.asking = true
	h.mu.Unlock()
	name = cleanName(name)
	who := ip
	if name != "" {
		who = "„" + name + "“ (" + ip + ")"
	}
	ok := askUser("RemoteLink", "Das Gerät "+who+" "+text, 45*time.Second)
	h.mu.Lock()
	defer h.mu.Unlock()
	h.asking = false
	if !ok {
		h.noAsk[ip] = time.Now().Add(time.Minute)
		return askNo
	}
	return askYes
}

// Kanal "cast" bzw. "cast-local": Tickets ausstellen oder zurückziehen
func (s *Server) castControl(c *frameConn) error {
	var m struct {
		Op      string   `json:"op"`
		Count   int      `json:"count"`
		Monitor string   `json:"monitor"`
		Tickets []string `json:"tickets"`
		Opts    castOpts `json:"opts"`
		Speaker string   `json:"speaker"` // Adresse eines Lautsprechers für den Ton
		Link    bool     `json:"link"`    // Link zum Weitergeben von Hand: länger gültig bis zum ersten Öffnen
	}
	c.SetDeadline(time.Now().Add(15 * time.Second))
	if err := c.readJSON(&m, 64<<10); err != nil {
		return err
	}
	switch m.Op {
	case "start":
		t, err := s.cast.create(m.Count, m.Monitor, m.Opts)
		if err != nil {
			return c.writeJSON(map[string]any{"ok": false, "error": err.Error()})
		}
		if m.Link {
			s.cast.mu.Lock()
			for _, k := range t {
				if x := s.cast.m[k]; x != nil {
					x.expires = time.Now().Add(ticketLink)
				}
			}
			s.cast.mu.Unlock()
		}
		res := map[string]any{"ok": true, "tickets": t}
		if m.Speaker != "" {
			k, err := s.cast.createAudio(net.ParseIP(m.Speaker), m.Monitor, m.Opts)
			if err != nil {
				s.cast.stop(t)
				return c.writeJSON(map[string]any{"ok": false, "error": err.Error()})
			}
			res["audio"], res["wav"] = k, m.Opts.Wav
		}
		return c.writeJSON(res)
	case "status":
		out := make([]map[string]any, len(m.Tickets))
		s.cast.mu.Lock()
		for i, k := range m.Tickets {
			if t := s.cast.m[k]; t != nil && t.conn != nil {
				out[i] = s.cast.video.status(t)
			}
		}
		s.cast.mu.Unlock()
		return c.writeJSON(map[string]any{"ok": true, "stats": out})
	case "stop":
		s.cast.stop(m.Tickets)
		return c.writeJSON(map[string]any{"ok": true})
	}
	return c.writeJSON(map[string]any{"ok": false, "error": "unbekannter Befehl"})
}

// ---- HTTP ----

type peekConn struct {
	net.Conn
	r *bufio.Reader
}

func (p *peekConn) Read(b []byte) (int, error) { return p.r.Read(b) }

func httpReply(c net.Conn, status int, ctype string, body []byte) {
	fmt.Fprintf(c, "HTTP/1.1 %d %s\r\nContent-Type: %s; charset=utf-8\r\nContent-Length: %d\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n"+
		"Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; connect-src 'self' ws://%s\r\nConnection: close\r\n\r\n", status, http.StatusText(status), ctype, len(body), c.LocalAddr())
	c.Write(body)
}

func (s *Server) http(c net.Conn, br *bufio.Reader, ip string) {
	req, err := http.ReadRequest(bufio.NewReader(io.LimitReader(br, 16<<10)))
	if err != nil {
		return
	}
	// Nur unter der eigenen IP-Adresse ansprechbar: verhindert, dass fremde Webseiten über einen
	// umgebogenen Namen (DNS-Rebinding) zugreifen.
	// Lautsprecher schicken den Host-Kopf teils ohne Port oder gar nicht; ihr Ticket gilt ohnehin nur für ihre Adresse.
	host, _, _ := net.SplitHostPort(req.Host)
	audio := strings.HasPrefix(req.URL.Path, "/audio/")
	if req.Method != "GET" && !(req.Method == "HEAD" && audio) || net.ParseIP(host) == nil && !audio {
		httpReply(c, 403, "text/plain", nil)
		return
	}
	p := req.URL.Path
	switch key := strings.TrimPrefix(p, "/cast/"); {
	case p == "/cast.js":
		httpReply(c, 200, "text/javascript", castJS)
	case audio:
		s.audio(c, strings.TrimSuffix(strings.TrimSuffix(strings.TrimPrefix(p, "/audio/"), ".mp3"), ".wav"), ip, req.Method == "HEAD")
	case key == p || key == "":
		httpReply(c, 404, "text/plain", nil)
	case strings.HasSuffix(key, "/ws"):
		s.castSocket(c, br, req, strings.TrimSuffix(key, "/ws"), ip)
	case strings.Contains(key, "/"):
		httpReply(c, 404, "text/plain", nil)
	default:
		httpReply(c, 200, "text/html", castPage)
	}
}

func (s *Server) castSocket(c net.Conn, br *bufio.Reader, req *http.Request, key, ip string) {
	o, err := url.Parse(req.Header.Get("Origin"))
	wsKey := req.Header.Get("Sec-WebSocket-Key")
	if err != nil || o.Host != req.Host || wsKey == "" || !strings.EqualFold(req.Header.Get("Upgrade"), "websocket") {
		httpReply(c, 403, "text/plain", nil)
		return
	}
	sum := sha1.Sum([]byte(wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	fmt.Fprintf(c, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", base64.StdEncoding.EncodeToString(sum[:]))
	w := &wsConn{Conn: c, r: br}
	defer w.Close()
	c.SetDeadline(time.Time{})
	if key == "ask" {
		if !s.cfg.AllowAsk {
			w.closeWith(closeDenied)
			return
		}
		w.writeMsg(1, []byte("waiting"))
		if s.cast.ask(req.URL.Query().Get("name"), ip, "möchte diesen Bildschirm anzeigen.\n\nErlauben? Es kann nur zusehen, nichts bedienen.") != askYes {
			log.Printf("Fernseher abgelehnt: %s", ip)
			w.closeWith(closeDenied)
			return
		}
		// Ab jetzt wie mit Ticket, aber nur für diese eine Verbindung
		t, err := s.cast.create(1, "", castOpts{Audio: 1})
		if err != nil {
			w.closeWith(closeDenied)
			return
		}
		key = t[0]
		defer s.cast.stop(t)
	}
	t, ok := s.cast.claim(key, ip, w)
	if !ok {
		log.Printf("Fernseher ohne gültiges Ticket: %s", ip)
		w.closeWith(closeDenied)
		return
	}
	defer s.cast.release(key, w)
	s.active.Add(1)
	defer s.active.Add(-1)
	log.Printf("Fernseher verbunden: %s", ip)
	if t.opts.Wide && t.monitor != "*" {
		if id := oneMonitor(t.monitor); id != "" {
			before := len(listMonitors()) > 0 && !sameShape(id)
			if _, err := display.hold(w, id, 16000, 9000); err == nil {
				defer display.free(w, id, true)
				if before { // der Aufnahme Zeit geben, die neue Größe zu sehen
					time.Sleep(time.Second)
				}
			}
		}
	}
	q := req.URL.Query()
	reason := "Das Video ist mehrfach abgebrochen"
	switch {
	case mini:
		reason = "Mini-Server"
	case t.monitor == "*":
		reason = "alle Monitore gewählt"
	case q.Get("video") != "1":
		reason = "Der Fernseher kann kein H.264"
	}
	if q.Get("video") == "1" && !mini && !t.noVideo && t.monitor != "*" {
		began := time.Now()
		if s.cast.video.serveVideo(w, t, q.Get("audio") == "1", 15*time.Second) {
			// Bricht das Video immer wieder sofort ab, bleibt es beim einfachen Bild
			if time.Since(began) > 30*time.Second {
				t.fails = 0
			} else if t.fails++; t.fails >= 5 {
				t.noVideo = true
			}
			log.Printf("Fernseher getrennt: %s", ip)
			return
		}
		v := s.cast.video
		v.mu.Lock()
		reason = v.reason
		if v.paused {
			reason = "PC gesperrt"
			v.plain[w] = true
			defer func() { v.mu.Lock(); delete(v.plain, w); v.mu.Unlock() }()
		} else {
			t.noVideo = true
		}
		v.mu.Unlock()
	}
	t.setMode(reason)
	log.Printf("Fernseher mit Einzelbildern: %s", reason)
	w.writeMsg(1, []byte("ok"))
	err = serveScreen(&frameConn{Conn: w, r: bufio.NewReader(w)}, t.monitor, true, true)
	log.Printf("Fernseher getrennt: %s %v", ip, err)
}

// ---- WebSocket (nur das Nötige) ----

type wsConn struct {
	net.Conn
	r      *bufio.Reader
	mu     sync.Mutex
	closed bool
	left   uint64 // Rest des aktuellen Rahmens
	mask   [4]byte
	pos    int
}

func (w *wsConn) writeMsg(op byte, b []byte) error {
	h := []byte{0x80 | op, 0}
	switch n := len(b); {
	case n < 126:
		h[1] = byte(n)
	case n < 1<<16:
		h[1] = 126
		h = binary.BigEndian.AppendUint16(h, uint16(n))
	default:
		h[1] = 127
		h = binary.BigEndian.AppendUint64(h, uint64(n))
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return net.ErrClosed
	}
	w.closed = op == 8
	w.Conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
	_, err := w.Conn.Write(append(h, b...))
	return err
}

func (w *wsConn) Write(b []byte) (int, error) {
	if err := w.writeMsg(2, b); err != nil {
		return 0, err
	}
	return len(b), nil
}

func (w *wsConn) closeWith(code uint16) {
	w.writeMsg(8, binary.BigEndian.AppendUint16(nil, code))
	// Kurz warten, damit der Browser den Grund noch lesen kann
	time.AfterFunc(time.Second, func() { w.Conn.Close() })
	time.Sleep(200 * time.Millisecond)
}

// readMsg liest einen kurzen, ungeteilten Text des Fernsehers.
func (w *wsConn) readMsg(max int) ([]byte, error) {
	if err := w.header(); err != nil {
		return nil, err
	}
	if w.left > uint64(max) {
		return nil, errors.New("Nachricht zu lang")
	}
	b := make([]byte, w.left)
	_, err := io.ReadFull(w, b)
	return b, err
}

// header liest bis zum nächsten Datenrahmen mit Inhalt.
func (w *wsConn) header() error {
	for w.left == 0 {
		var h [2]byte
		if _, err := io.ReadFull(w.r, h[:]); err != nil {
			return err
		}
		n := uint64(h[1] & 127)
		var x [8]byte
		if n == 126 {
			if _, err := io.ReadFull(w.r, x[:2]); err != nil {
				return err
			}
			n = uint64(binary.BigEndian.Uint16(x[:]))
		} else if n == 127 {
			if _, err := io.ReadFull(w.r, x[:]); err != nil {
				return err
			}
			n = binary.BigEndian.Uint64(x[:])
		}
		if h[1]&128 == 0 || n > 1<<20 {
			return errors.New("ungültiger WebSocket-Rahmen")
		}
		if _, err := io.ReadFull(w.r, w.mask[:]); err != nil {
			return err
		}
		w.pos = 0
		switch h[0] & 15 {
		case 0, 1, 2:
			w.left = n
		default: // Steuerrahmen: höchstens 125 Byte
			if n > 125 {
				return errors.New("ungültiger WebSocket-Rahmen")
			}
			p := make([]byte, n)
			if _, err := io.ReadFull(w.r, p); err != nil {
				return err
			}
			for i := range p {
				p[i] ^= w.mask[i&3]
			}
			if h[0]&15 == 8 {
				return io.EOF
			}
			if h[0]&15 == 9 {
				w.writeMsg(10, p)
			}
		}
	}
	return nil
}

func (w *wsConn) Read(b []byte) (int, error) {
	if err := w.header(); err != nil {
		return 0, err
	}
	if uint64(len(b)) > w.left {
		b = b[:w.left]
	}
	n, err := w.r.Read(b)
	for i := 0; i < n; i++ {
		b[i] ^= w.mask[w.pos&3]
		w.pos++
	}
	w.left -= uint64(n)
	return n, err
}
