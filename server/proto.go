package main

// Verbindungsprotokoll: TLS + gegenseitiger Passwort-Nachweis, danach je nach
// Kanaltyp Bildschirm (RFB), Steuerung (Zwischenablage usw.) oder Dateien.

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/scrypt"
)

const (
	defaultPort  = 5980
	discoverPing = "REMOTELINK?"
	maxFrame     = 8 << 20
)

// wird beim Bauen gesetzt: -ldflags "-X main.version=1.2.3"
var version = "0.0.0"

type Config struct {
	Salt     []byte `json:"salt"`
	Key      []byte `json:"key"`
	Port     int    `json:"port"`
	ViewOnly bool   `json:"viewOnly"`
	AllowAsk bool   `json:"allowAsk"` // Fernseher ohne Ticket: am PC nachfragen
	// Fernsteuern ohne Passwort: am PC nachfragen
	AllowSession bool `json:"allowSession"`
	// Anmeldungen aufschreiben und am Bildschirm melden
	Notify bool `json:"notify"`
	Strong bool `json:"strong"` // Passwort erfüllt die heutige Mindestlänge
	Panel  bool `json:"panel"`  // auch bei Anmeldung mit dem Passwort ein Fenster zeigen, wer verbunden ist
	path   string
}

func deriveKey(pw string, salt []byte) []byte {
	k, err := scrypt.Key([]byte(pw), salt, 16384, 8, 1, 32)
	if err != nil {
		panic(err)
	}
	return k
}

func loadConfig(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	c := &Config{path: path}
	if err := json.Unmarshal(b, c); err != nil {
		return nil, err
	}
	if len(c.Key) != 32 || len(c.Salt) < 8 {
		return nil, errors.New("Konfiguration unvollständig (kein Passwort gesetzt)")
	}
	if c.Port == 0 {
		c.Port = defaultPort
	}
	if c.Port < 1 || c.Port > 65535 {
		return nil, errors.New("ungültiger Port")
	}
	return c, nil
}

type Monitor struct {
	ID      string `json:"id"`
	X       int    `json:"x"`
	Y       int    `json:"y"`
	W       int    `json:"w"`
	H       int    `json:"h"`
	Primary bool   `json:"primary"`
}

func makeCert() (tls.Certificate, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	t := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "RemoteLink"},
		NotBefore:    time.Now().Add(-48 * time.Hour),
		NotAfter:     time.Now().Add(20 * 365 * 24 * time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, t, t, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	fp := sha256.Sum256(der)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, fp[:], nil
}

// ---- Rahmen: 4 Byte Länge + Daten ----

type frameConn struct {
	net.Conn
	r  *bufio.Reader
	mu sync.Mutex
	q  chan []byte // nur Videoquelle: Befehle, die nicht warten dürfen
}

func (c *frameConn) readFrame(max int) ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(c.r, h[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(h[:])
	if uint64(n) > uint64(max) {
		return nil, fmt.Errorf("Rahmen zu groß: %d", n)
	}
	b := make([]byte, n)
	_, err := io.ReadFull(c.r, b)
	return b, err
}

func (c *frameConn) writeFrame(b []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	// Eine Gegenstelle, die nichts mehr abnimmt, darf uns nicht ewig blockieren.
	c.SetWriteDeadline(time.Now().Add(60 * time.Second))
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(b)))
	if _, err := c.Conn.Write(append(h[:], b...)); err != nil {
		return err
	}
	return nil
}

// queue verschickt nebenher; staut es sich, ist die Gegenstelle hin.
func (c *frameConn) queue(b []byte) {
	select {
	case c.q <- b:
	default:
		c.Close()
	}
}

func (c *frameConn) readJSON(v any, max int) error {
	b, err := c.readFrame(max)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

func (c *frameConn) writeJSON(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.writeFrame(b)
}

// ---- Schutz vor Passwort-Raten ----

type guard struct {
	mu     sync.Mutex
	strict bool // Sperre wächst mit jedem weiteren Fehlversuch
	m      map[string]*guardEntry
}
type guardEntry struct {
	fails int
	until time.Time
	last  time.Time
}

func (g *guard) blocked(ip string) time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()
	if e := g.m[ip]; e != nil {
		return time.Until(e.until)
	}
	return 0
}

// result liefert die Zahl der Fehlversuche in Folge.
func (g *guard) result(ip string, ok bool) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	if ok {
		delete(g.m, ip)
		return 0
	}
	if len(g.m) > 10000 {
		g.m = map[string]*guardEntry{}
	}
	e := g.m[ip]
	if e == nil {
		e = &guardEntry{}
		g.m[ip] = e
	}
	if time.Since(e.last) > time.Hour {
		e.fails = 0
	}
	e.last = time.Now()
	e.fails++
	if e.fails >= 5 {
		d := 30 * time.Second
		for i := 5; g.strict && i < e.fails && d < 15*time.Minute; i++ {
			d *= 2
		}
		if d > 15*time.Minute {
			d = 15 * time.Minute
		}
		e.until = time.Now().Add(d)
	}
	return e.fails
}

// Nur Adressen aus LAN/VPN zulassen, nie aus dem offenen Internet.
var cgnat = net.IPNet{IP: net.IPv4(100, 64, 0, 0).To4(), Mask: net.CIDRMask(10, 32)}

func localAddr(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil && cgnat.Contains(ip4) {
		return true
	}
	return ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast()
}

type Server struct {
	cfg    *Config
	fp     []byte
	guard  guard
	cast   *castHub
	grants grants
	active atomic.Int32 // laufende Fernsteuerungen und Fernseher
	fixed  bool         // Schlüssel des Servers bleibt über Neustarts gleich
	pwKey  atomic.Value // []byte, aus dem Passwort abgeleitet
	pwMu   sync.Mutex
	strong atomic.Bool
	book   *loginBook
	connMu sync.Mutex
	conns  map[net.Conn]string // mit dem Passwort angemeldet
	next   atomic.Value        // Mini-Server: Version, die eingebaut werden soll
	people *people
	preAu  chan struct{} // begrenzt gleichzeitige, noch nicht angemeldete Verbindungen
}

func serve(cfg *Config) error {
	dir := filepath.Dir(cfg.path)
	cert, fp, fixed, err := serverCert(dir)
	if err != nil {
		return err
	}
	s := &Server{cfg: cfg, fp: fp, guard: guard{m: map[string]*guardEntry{}}, cast: newCastHub(), grants: grants{m: map[string]*grant{}}, preAu: make(chan struct{}, 64), fixed: fixed, book: newBook(cfg.Notify, dir), conns: map[net.Conn]string{}}
	s.guard.strict = cfg.Notify
	s.people = newPeople(cfg, s.grants.end)
	s.grants.restore(filepath.Join(dir, "neustart.json"))
	s.pwKey.Store(cfg.Key)
	s.strong.Store(cfg.Strong)
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", cfg.Port))
	if err != nil {
		return err
	}
	log.Printf("RemoteLink Server %s bereit auf Port %d", version, cfg.Port)
	go discovery(cfg.Port)
	go s.updateMini()
	tc := &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13}
	for {
		c, err := ln.Accept()
		if err != nil {
			log.Printf("accept: %v", err)
			time.Sleep(200 * time.Millisecond)
			continue
		}
		go s.handle(c, tc)
	}
}

func hostOf(a net.Addr) (string, net.IP) {
	h, _, _ := net.SplitHostPort(a.String())
	if i := strings.IndexByte(h, '%'); i >= 0 {
		h = h[:i]
	}
	ip := net.ParseIP(h)
	return h, ip
}

func mac(key []byte, who, typ string, nonce, cnonce, fp []byte) []byte {
	h := hmac.New(sha256.New, key)
	fmt.Fprintf(h, "%s|%s|", who, typ)
	h.Write(nonce)
	h.Write(cnonce)
	h.Write(fp)
	return h.Sum(nil)
}

type clientHello struct {
	Type    string `json:"type"`
	Cnonce  []byte `json:"cnonce"`
	Proof   []byte `json:"proof"`
	Monitor string `json:"monitor"`
	SID     string `json:"sid"`     // Sitzung ohne Passwort
	Name    string `json:"name"`    // Name des anfragenden Geräts bei "ask"
	Version string `json:"version"` // gewünschte Serverversion bei "update"
	Op      string `json:"op"`      // bei "invite": create, revoke oder leer
	Minutes int    `json:"minutes"`
	View    bool   `json:"view"`
	Beta    bool   `json:"beta"` // bei "remote-update": auch Vorabversionen
	Port    int    `json:"port"` // eigener Port bei "offer"
	CV      int    `json:"cv"`   // 2 = verbindet sich nach „Beendet“ nicht von selbst neu
}

func (s *Server) handle(raw net.Conn, tc *tls.Config) {
	defer raw.Close()
	defer func() {
		if r := recover(); r != nil {
			log.Printf("Fehler in Verbindung: %v\n%s", r, debug.Stack())
		}
	}()
	host, ip := hostOf(raw.RemoteAddr())
	if !localAddr(ip) {
		log.Printf("abgelehnt (nicht LAN/VPN): %s", host)
		return
	}
	select {
	case s.preAu <- struct{}{}:
	default:
		return
	}
	var once sync.Once
	release := func() { once.Do(func() { <-s.preAu }) }
	defer release()
	if t, ok := raw.(*net.TCPConn); ok {
		t.SetNoDelay(true)
		t.SetKeepAlivePeriod(20 * time.Second)
	}
	raw.SetDeadline(time.Now().Add(15 * time.Second))
	// TLS beginnt mit 0x16; ein Browser (Fernseher) dagegen mit "GET"
	br := bufio.NewReader(raw)
	if b, err := br.Peek(1); err != nil {
		return
	} else if b[0] == 'G' || b[0] == 'H' {
		release()
		s.http(raw, br, host)
		return
	}
	tl := tls.Server(&peekConn{raw, br}, tc)
	c := &frameConn{Conn: tl, r: bufio.NewReaderSize(tl, 64<<10)}
	nonce := make([]byte, 32)
	rand.Read(nonce)
	hn, _ := os.Hostname()
	if err := c.writeJSON(map[string]any{"v": 1, "app": "remotelink", "version": version, "name": hn, "salt": s.cfg.Salt, "nonce": nonce, "ask": s.cfg.AllowSession, "mini": mini, "offer": s.cfg.AllowSession && !mini}); err != nil {
		return
	}
	var h clientHello
	if err := c.readJSON(&h, 64<<10); err != nil {
		return
	}
	// Programme auf diesem PC dürfen den eigenen Bildschirm auf einen Fernseher schicken. Webseiten im
	// Browser kommen hier nicht hin, weil sie dieses Protokoll nicht sprechen können.
	if h.Type == "cast-local" || h.Type == "cast-source" || h.Type == "update" || h.Type == "invite" || h.Type == "logins" || h.Type == "panel" {
		if !ip.IsLoopback() {
			return
		}
		switch h.Type {
		case "invite":
			release()
			if err := s.inviteControl(c, &h); err != nil {
				log.Printf("Einladung: %v", err)
			}
			return
		case "panel":
			release()
			if c.writeJSON(map[string]any{"ok": true}) != nil {
				return
			}
			raw.SetDeadline(time.Time{})
			s.people.servePanel(c)
			return
		case "logins":
			c.writeJSON(map[string]any{"ok": true, "list": s.book.entries()})
			return
		case "cast-source":
			release()
			if c.writeJSON(map[string]any{"ok": true}) != nil {
				return
			}
			raw.SetDeadline(time.Time{})
			c.q = make(chan []byte, 256)
			done := make(chan struct{})
			defer close(done)
			go func() {
				for {
					select {
					case b := <-c.q:
						if c.writeFrame(b) != nil {
							c.Close()
							return
						}
					case <-done:
						return
					}
				}
			}()
			log.Printf("Videoquelle getrennt: %v", s.cast.video.serveSource(c))
			return
		case "update":
			release()
			raw.SetDeadline(time.Now().Add(5 * time.Minute))
			res := map[string]any{"ok": true}
			if n := s.active.Load(); n > 0 {
				res = map[string]any{"ok": false, "error": "busy"}
			} else if err := selfUpdate(h.Version); err != nil {
				log.Printf("Update: %v", err)
				res = map[string]any{"ok": false, "error": err.Error()}
			}
			c.writeJSON(res)
			return
		}
		if c.writeJSON(map[string]any{"ok": true, "monitors": listMonitors(), "viewOnly": s.cfg.ViewOnly, "allowAsk": s.cfg.AllowAsk, "allowSession": s.cfg.AllowSession, "notify": s.cfg.Notify, "strong": s.strong.Load(), "panel": s.cfg.Panel}) == nil {
			s.castControl(c)
		}
		return
	}
	if d := s.people.barred(host, h.CV >= 2); d > 0 && (h.Type == "ask" || h.Type == "offer") {
		c.writeJSON(map[string]any{"ok": false, "error": "denied"})
		return
	}
	if h.Type == "ask" {
		release()
		if err := s.askSession(c, h.Name, host); err != nil {
			log.Printf("Anfrage von %s: %v", host, err)
		}
		return
	}
	if h.Type == "offer" {
		release()
		if err := s.offer(c, &h, host); err != nil {
			log.Printf("Angebot von %s: %v", host, err)
		}
		return
	}
	if d := s.guard.blocked(host); d > 0 {
		c.writeJSON(map[string]any{"ok": false, "error": "blocked", "wait": int(d.Seconds()) + 1})
		return
	}
	key := s.key()
	if h.SID != "" {
		if key = s.grants.key(h.SID, host); key == nil {
			c.writeJSON(map[string]any{"ok": false, "error": "session"})
			return
		}
	}
	if len(h.Cnonce) != 32 || !hmac.Equal(h.Proof, mac(key, "client", h.Type, nonce, h.Cnonce, s.fp)) {
		s.book.wrong(host, s.guard.result(host, false))
		log.Printf("falsches Passwort von %s", host)
		time.Sleep(300 * time.Millisecond)
		c.writeJSON(map[string]any{"ok": false, "error": "auth"})
		return
	}
	s.guard.result(host, true)
	release()
	if d := s.people.barred(host, h.CV >= 2); d > 0 && h.Type != "test" {
		c.writeJSON(map[string]any{"ok": false, "error": "ended", "wait": int(d.Seconds()) + 1})
		return
	}
	viewOnly := s.cfg.ViewOnly
	if h.SID != "" {
		view, ok := s.grants.claim(h.SID, host)
		if !ok {
			c.writeJSON(map[string]any{"ok": false, "error": "session"})
			return
		}
		viewOnly = viewOnly || view
		defer s.grants.use(h.SID, func() { raw.Close() })()
	}
	var who *visitor
	may := newRights(!viewOnly)
	switch h.Type {
	case "screen", "control", "audio", "game", "bench", "files", "voice", "cam":
		v, leave := s.people.enter(host, h.Name, h.SID, h.Type, raw, !viewOnly)
		defer leave()
		who, may = v, v.rights
		viewOnly = may.look()
	}
	if err := c.writeJSON(map[string]any{"ok": true, "proof": mac(key, "server", h.Type, nonce, h.Cnonce, s.fp),
		"monitors": listMonitors(), "macs": macList(), "viewOnly": viewOnly, "service": isService(), "privacy": !viewOnly && privacyPossible(), "input": 3, "audio": true, "talk": !mini, "cam": !mini, "rec": !mini, "rights": may.info(), "safeMode": !mini && !viewOnly && isService(), "off": !mini && !viewOnly, "game": !mini, "raw": !mini, "link": linkMbit(raw), "display": !viewOnly && displayPossible(), "vmon": vmonInfo(viewOnly), "noMonitor": !viewOnly && !realMonitor(), "remoteUpdate": h.SID == "" && !viewOnly, "padDriver": padDriver(), "fixed": s.fixed, "setpw": h.SID == "" && !viewOnly}); err != nil {
		return
	}
	raw.SetDeadline(time.Time{})
	log.Printf("verbunden: %s (%s)", host, h.Type)
	s.active.Add(1)
	defer s.active.Add(-1)
	if h.SID == "" {
		s.connMu.Lock()
		s.conns[raw] = host
		s.connMu.Unlock()
		defer func() {
			s.connMu.Lock()
			delete(s.conns, raw)
			s.connMu.Unlock()
		}()
		if !hmac.Equal(key, s.key()) { // Passwort wurde in diesem Augenblick geändert
			return
		}
	}
	if h.Type != "test" {
		defer s.book.enter(host, h.Name)()
	}
	var err error
	switch h.Type {
	case "screen":
		err = serveScreen(c, h.Monitor, may, false)
	case "control":
		err = s.serveControl(c, who, h.SID == "")
	case "audio":
		if t, ok := raw.(*net.TCPConn); ok { // Ton darf sich unterwegs nicht anstauen
			t.SetWriteBuffer(16 << 10)
		}
		err = serveAudio(c, !viewOnly)
	case "game", "bench":
		if h.Type == "bench" {
			err = serveBench(c)
		} else {
			err = serveGame(c, may)
		}
	case "remote-update":
		if h.SID == "" && !viewOnly {
			err = s.remoteUpdate(c, h.Beta)
		}
	case "voice":
		err = s.people.serveTalk(c, who, voiceKind, voiceMax)
	case "cam":
		err = s.people.serveTalk(c, who, camKind, camMax)
	case "files":
		if !may.files.Load() {
			c.writeJSON(map[string]any{"ok": false, "error": "Dateien sind für diese Sitzung am anderen PC nicht erlaubt."})
			return
		}
		err = serveFiles(c)
	case "cast":
		err = s.castControl(c)
	case "test":
	default:
		err = errors.New("unbekannter Kanal")
	}
	log.Printf("getrennt: %s (%s) %v", host, h.Type, err)
}

// ---- Steuerkanal ----

func (s *Server) serveControl(c *frameConn, who *visitor, byPassword bool) error {
	host, may := who.host, who.rights
	stop := make(chan struct{})
	defer close(stop)
	defer c.startQueue(256)()
	defer s.people.listen(who, c)()
	defer clip.subscribe(func(t string) {
		if may.clip.Load() {
			c.writeJSON(map[string]any{"ev": "clipboard", "text": t})
		}
	})()
	go func() {
		last := ""
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		n := 0
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
			}
			b, _ := json.Marshal(listMonitors())
			if string(b) != last {
				last = string(b)
				if c.writeJSON(map[string]any{"ev": "monitors", "monitors": json.RawMessage(b)}) != nil {
					c.Close()
					return
				}
			}
			if n++; n%10 == 0 {
				if c.writeJSON(map[string]any{"ev": "ping"}) != nil {
					c.Close()
					return
				}
			}
		}
	}()
	fits := map[string]bool{} // Monitore, deren Auflösung diese Verbindung umgestellt hat
	defer func() {
		for id := range fits {
			display.free(c, id, true)
		}
	}()
	defer vmon.free(c, true)
	hidden := false
	defer func() {
		if hidden {
			privacy.off(true)
		}
	}()
	for {
		var m struct {
			Op   string          `json:"op"`
			Key  []byte          `json:"key"`
			Text string          `json:"text"`
			On   bool            `json:"on"`
			Mon  string          `json:"monitor"`
			W    int             `json:"w"`
			H    int             `json:"h"`
			Hz   int             `json:"hz"`
			Auto bool            `json:"auto"`
			Safe bool            `json:"safe"`
			Rec  json.RawMessage `json:"rec"`
			Draw drawing         `json:"draw"`
		}
		if err := c.readJSON(&m, maxFrame); err != nil {
			return err
		}
		switch m.Op { // geht auch beim Zusehen
		case "chat":
			s.people.chatFrom(who, m.Text)
			continue
		case "call":
			s.people.callFrom(who, m.On)
			continue
		case "rec":
			s.people.recFrom(who, m.Rec)
			continue
		case "draw":
			s.people.draw(who, &m.Draw)
			continue
		case "clipboard":
			if may.clip.Load() {
				clip.set(m.Text)
			}
			continue
		}
		if may.look() {
			continue
		}
		switch m.Op {
		case "restart":
			r := map[string]any{"ev": "restart", "ok": true}
			if err := s.restart(who, m.Safe); err != nil {
				r["ok"], r["text"] = false, err.Error()
			}
			c.writeJSON(r)
		case "shutdown":
			r := map[string]any{"ev": "shutdown", "ok": true}
			if err := s.shutdown(who); err != nil {
				r["ok"], r["text"] = false, err.Error()
			}
			c.writeJSON(r)
		case "sas":
			if err := sendSAS(); err != nil {
				c.writeJSON(map[string]any{"ev": "error", "text": err.Error()})
			}
		case "password":
			r := map[string]any{"ev": "password", "ok": true}
			err := errors.New("Das geht nur nach Anmeldung mit dem Passwort.")
			if byPassword {
				err = s.changePassword(m.Key, host)
			}
			if err != nil {
				r = map[string]any{"ev": "password", "ok": false, "text": err.Error()}
			}
			c.writeJSON(r)
		case "display": // Auflösung an den Bildschirm des Betrachters anpassen, mit w = 0 zurück
			id := oneMonitor(m.Mon)
			if m.W == 0 {
				display.free(c, id, false)
				delete(fits, id)
				continue
			}
			r := map[string]any{"ev": "display", "ok": true, "monitor": m.Mon}
			if x, err := display.hold(c, id, m.W, m.H); err != nil {
				r["ok"], r["text"] = false, err.Error()
			} else {
				fits[id] = true
				r["w"], r["h"] = x.W, x.H
			}
			c.writeJSON(r)
		case "vmon": // virtueller Monitor: an, aus oder mit auto nur, wenn dort kein echter an ist
			r := map[string]any{"ev": "vmon"}
			if m.On {
				if _, err := vmon.hold(c, dispMode{m.W, m.H, m.Hz}, m.Auto); err != nil {
					r["text"] = err.Error()
				}
			} else {
				vmon.free(c, false)
			}
			r["on"] = vmon.active()
			c.writeJSON(r)
		case "vmon-driver": // ausdrücklich gewünscht
			go func() {
				r := map[string]any{"ev": "vmon-driver", "ok": true}
				if err := installVmon(); err != nil {
					log.Printf("Virtueller Monitor: %v", err)
					r["ok"], r["text"] = false, err.Error()
				}
				c.writeJSON(r)
			}()
		case "pad-driver": // ausdrücklich gewünscht: Controller-Treiber einrichten
			go func() {
				r := map[string]any{"ev": "pad-driver", "ok": true}
				if err := installPadDriver(); err != nil {
					r["ok"], r["text"] = false, err.Error()
				}
				c.writeJSON(r)
			}()
		case "update": // Mini-Server: Die App hat gemerkt, dass er veraltet ist
			go func() {
				if err := s.checkMini(); err != nil {
					log.Printf("Update: %v", err)
					c.writeJSON(map[string]any{"ev": "error", "text": "Der Mini-Server dort ist veraltet und konnte sich nicht aktualisieren: " + err.Error()})
				}
			}()
		case "lock":
			lockWorkstation()
		case "privacy":
			if m.On && !hidden {
				if err := privacy.on(); err != nil {
					log.Printf("Ausblenden: %v", err)
					c.writeJSON(map[string]any{"ev": "error", "text": err.Error()})
				} else {
					hidden = true
				}
			} else if !m.On && hidden {
				hidden = false
				privacy.off(false)
			}
			c.writeJSON(map[string]any{"ev": "privacy", "on": hidden})
		}
	}
}

// ---- Zwischenablage-Verteiler ----

type clipHub struct {
	mu   sync.Mutex
	subs map[int]func(string)
	next int
	last string
	once sync.Once
	in   chan string
}

var clip = &clipHub{subs: map[int]func(string){}, in: make(chan string, 8)}

func normNL(s string) string { return strings.ReplaceAll(s, "\r\n", "\n") }

func (h *clipHub) subscribe(f func(string)) func() {
	h.once.Do(func() { go clipboardLoop(h.in, h.changed) })
	h.mu.Lock()
	defer h.mu.Unlock()
	id := h.next
	h.next++
	h.subs[id] = f
	return func() { h.mu.Lock(); delete(h.subs, id); h.mu.Unlock() }
}
func (h *clipHub) set(t string) {
	h.mu.Lock()
	h.last = normNL(t)
	h.mu.Unlock()
	select {
	case h.in <- t:
	default:
	}
}
func (h *clipHub) changed(t string) {
	h.mu.Lock()
	if normNL(t) == h.last || len(t) > maxFrame/2 {
		h.mu.Unlock()
		return
	}
	h.last = normNL(t)
	var fs []func(string)
	for _, f := range h.subs {
		fs = append(fs, f)
	}
	h.mu.Unlock()
	for _, f := range fs {
		go f(t)
	}
}

// ---- Auffinden im Netzwerk ----

func macList() []string {
	var out []string
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || len(i.HardwareAddr) != 6 {
			continue
		}
		as, _ := i.Addrs()
		for _, a := range as {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && localAddr(n.IP) {
				out = append(out, i.HardwareAddr.String())
				break
			}
		}
	}
	return out
}

func discovery(port int) {
	for {
		pc, err := net.ListenPacket("udp4", fmt.Sprintf(":%d", port))
		if err != nil {
			log.Printf("Netzwerksuche: %v", err)
			time.Sleep(30 * time.Second)
			continue
		}
		buf := make([]byte, 512)
		for {
			n, a, err := pc.ReadFrom(buf)
			if err != nil {
				time.Sleep(100 * time.Millisecond)
				if errors.Is(err, net.ErrClosed) {
					break
				}
				continue
			}
			_, ip := hostOf(a)
			if string(buf[:n]) != discoverPing || !localAddr(ip) {
				continue
			}
			hn, _ := os.Hostname()
			b, _ := json.Marshal(map[string]any{"app": "remotelink", "name": hn, "port": port, "version": version})
			pc.WriteTo(b, a)
		}
		pc.Close()
	}
}

// vmonInfo: Zustand des virtuellen Monitors für die App, leer = gibt es hier nicht
func vmonInfo(viewOnly bool) string {
	if viewOnly {
		return ""
	}
	return vmonState()
}
