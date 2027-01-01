package main

// Wer ist gerade mit diesem PC verbunden? Alle Kanäle eines Geräts bilden einen Besuch. Die App auf
// diesem PC hängt über 127.0.0.1 daran: Sie zeigt die Besuche an, kann sie beenden oder einschränken
// und trägt Chat, Stimme und Zeichnungen auf den Bildschirm.

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"log"
	"net"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// ---- Rechte ----

type rights struct {
	control, files, clip atomic.Bool
	mu                   sync.Mutex
	gates                map[*gate]bool
}

func newRights(all bool) *rights {
	r := &rights{gates: map[*gate]bool{}}
	r.control.Store(all)
	r.files.Store(all)
	r.clip.Store(all)
	return r
}

func (r *rights) look() bool { return r == nil || !r.control.Load() }

func (r *rights) setControl(on bool) {
	if r.control.Swap(on) == on || on {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for g := range r.gates {
		g.release()
		if g.off != nil {
			g.off()
		}
	}
}

func (r *rights) info() map[string]any {
	return map[string]any{"control": r.control.Load(), "files": r.files.Load(), "clip": r.clip.Load()}
}

// Wann hat zuletzt jemand aus der Ferne geklickt oder getippt? Was danach sofort im Fenster am PC
// ankommt, hat kein Mensch vor Ort gedrückt.
var remoteTouch atomic.Int64

func touched() bool { return time.Since(time.Unix(0, remoteTouch.Load())) < 1500*time.Millisecond }
func touch()        { remoteTouch.Store(time.Now().UnixNano()) }

// gate lässt Maus und Tastatur nur durch, solange der Besuch bedienen darf, und lässt gehaltene Tasten
// los, sobald er es nicht mehr darf.
type gate struct {
	mu   sync.Mutex
	r    *rights
	mk   func() Input
	in   Input
	mask int
	off  func() // läuft zusätzlich, wenn das Bedienen entzogen wird
	shut bool
}

func newGate(r *rights, mk func() Input) *gate {
	g := &gate{r: r, mk: mk}
	if r != nil {
		r.mu.Lock()
		r.gates[g] = true
		r.mu.Unlock()
	}
	return g
}

func (g *gate) do(f func(Input)) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.shut || g.r.look() {
		return
	}
	if g.in == nil {
		g.in = g.mk()
	}
	f(g.in)
}

func (g *gate) release() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.in != nil {
		g.in.ReleaseAll()
		g.in = nil
	}
}

func (g *gate) click(mask int) {
	if mask != g.mask || mask != 0 {
		touch()
	}
	g.mask = mask
}

func (g *gate) Key(k uint32, d bool) { g.do(func(in Input) { touch(); in.Key(k, d) }) }
func (g *gate) Scan(c uint16, d bool) {
	g.do(func(in Input) { touch(); in.Scan(c, d) })
}
func (g *gate) Pointer(m, x, y int) { g.do(func(in Input) { g.click(m); in.Pointer(m, x, y) }) }
func (g *gate) Move(m, x, y int)    { g.do(func(in Input) { g.click(m); in.Move(m, x, y) }) }
func (g *gate) Wheel(x, y int)      { g.do(func(in Input) { in.Wheel(x, y) }) }
func (g *gate) ReleaseAll() {
	if g.r != nil {
		g.r.mu.Lock()
		delete(g.r.gates, g)
		g.r.mu.Unlock()
	}
	g.release()
	g.mu.Lock()
	g.shut = true
	g.mu.Unlock()
}

// ---- Besuche ----

type chatLine struct {
	Here bool   `json:"here"` // am PC geschrieben
	Text string `json:"text"`
	At   int64  `json:"at"`
}

type visitor struct {
	id         int
	host, name string
	sid        string
	since      time.Time
	rights     *rights
	conns      map[net.Conn]string
	ctl        map[*frameConn]bool
	chat       []chatLine
	gone       *time.Timer
	call       string // leer, in = Besuch möchte sprechen, out = der PC möchte sprechen, on
	callT      *time.Timer
	voice, cam *frameConn
	drawErr    time.Time
	chatAt     time.Time
	chatN      int
}

func (v *visitor) key() string { return v.host + "|" + v.sid }

// tell geht an alle Fenster des Besuchs.
func (v *visitor) tell(m map[string]any) {
	b, _ := json.Marshal(m)
	for c := range v.ctl {
		c.queue(b)
	}
}

type bar struct {
	name  string
	until time.Time
	hard  bool
}

type people struct {
	mu     sync.Mutex
	next   int
	m      map[string]*visitor
	bars   map[string]*bar
	panels map[*frameConn]bool
	talker *frameConn // App, in der das Gespräch angenommen wurde
	always bool       // Fenster auch bei Anmeldung mit dem Passwort zeigen
	capped bool       // PC erlaubt grundsätzlich nur Zusehen
	start  func(...string) error
	at     time.Time // letzter Start der App
	drop   func(sid string)
	linger time.Duration // so lange gelten Einschränkungen nach dem Trennen weiter
}

func newPeople(cfg *Config, drop func(string)) *people {
	return &people{m: map[string]*visitor{}, bars: map[string]*bar{}, panels: map[*frameConn]bool{}, always: cfg.Panel, capped: cfg.ViewOnly, start: launchApp, drop: drop, linger: 10 * time.Minute}
}

// barred sagt, wie lange ein Gerät nach dem Beenden durch diesen PC noch draußen bleibt. Ältere Apps
// verbinden sich von selbst neu; für sie verlängert sich die Frist mit jedem Versuch.
func (p *people) barred(host string, modern bool) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	b := p.bars[host]
	if b == nil {
		return 0
	}
	d := time.Until(b.until)
	if d <= 0 {
		delete(p.bars, host)
		return 0
	}
	if !b.hard && !modern {
		b.until = time.Now().Add(40 * time.Second)
	}
	return d
}

// enter meldet einen Kanal an. Die Rückgabe meldet ihn wieder ab.
func (p *people) enter(host, name, sid, typ string, c net.Conn, all bool) (*visitor, func()) {
	p.mu.Lock()
	defer p.mu.Unlock()
	v := p.m[host+"|"+sid]
	if v == nil {
		p.next++
		v = &visitor{id: p.next, host: host, sid: sid, since: time.Now(), rights: newRights(all), conns: map[net.Conn]string{}, ctl: map[*frameConn]bool{}}
		p.m[v.key()] = v
	}
	if name = cleanName(name); name != "" {
		v.name = name
	}
	if v.gone != nil {
		v.gone.Stop()
		v.gone = nil
	}
	first := len(v.conns) == 0
	if first {
		v.since = time.Now()
	}
	v.conns[c] = typ
	if first {
		p.publish()
		p.watchKey()
		if p.visible() {
			go p.need()
		}
	}
	var once sync.Once
	return v, func() {
		once.Do(func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			delete(v.conns, c)
			if len(v.conns) > 0 || p.m[v.key()] != v {
				return
			}
			p.hangup(v)
			p.publish()
			p.watchKey()
			v.gone = time.AfterFunc(p.linger, func() {
				p.mu.Lock()
				defer p.mu.Unlock()
				if len(v.conns) == 0 && p.m[v.key()] == v {
					delete(p.m, v.key())
				}
			})
		})
	}
}

func (p *people) here() (l []*visitor) {
	for _, v := range p.m {
		if len(v.conns) > 0 {
			l = append(l, v)
		}
	}
	return
}

// visible: Muss am PC zu sehen sein, dass jemand verbunden ist?
func (p *people) visible() bool {
	for _, v := range p.here() {
		if p.always || v.sid != "" {
			return true
		}
	}
	return false
}

func (p *people) watchKey() { endKey(len(p.here()) > 0, p.endAll) }

// need sorgt dafür, dass die App auf diesem PC läuft.
func (p *people) need() error {
	p.mu.Lock()
	if len(p.panels) > 0 || time.Since(p.at) < 10*time.Second {
		p.mu.Unlock()
		return nil
	}
	p.at = time.Now()
	seen := p.visible()
	p.mu.Unlock()
	err := p.start("--panel")
	if err != nil {
		log.Printf("Sitzungsfenster: %v", err)
		p.mu.Lock()
		p.at = time.Time{}
		p.mu.Unlock()
		if seen {
			notice("Dieser PC wird gerade ferngesteuert.\nBeenden: Strg + Alt + Umschalt + Ende")
		}
	}
	return err
}

func (p *people) state() []byte {
	l, b := []map[string]any{}, []map[string]any{}
	for _, v := range p.here() {
		r := v.rights.info()
		r["id"], r["name"], r["host"], r["since"], r["guest"], r["call"] = v.id, v.name, v.host, v.since.UnixMilli(), v.sid != "", v.call
		l = append(l, r)
	}
	for h, x := range p.bars {
		if x.hard && time.Now().Before(x.until) {
			b = append(b, map[string]any{"host": h, "name": x.name, "until": x.until.UnixMilli()})
		}
	}
	j, _ := json.Marshal(map[string]any{"ev": "people", "list": l, "bars": b, "show": p.visible(), "capped": p.capped})
	return j
}

func (p *people) publish() { p.toPanels(p.state()) }

func (p *people) toPanels(b []byte) {
	for c := range p.panels {
		c.queue(b)
	}
}

func (p *people) find(id int) *visitor {
	for _, v := range p.m {
		if v.id == id {
			return v
		}
	}
	return nil
}

// end trennt einen Besuch. Mit d bleibt das Gerät so lange ausgesperrt.
func (p *people) end(v *visitor, d time.Duration) {
	hard := d > 0
	if !hard {
		d = 5 * time.Second // nur für Kanäle, die gerade im Aufbau sind
	}
	p.bars[v.host] = &bar{name: v.name, until: time.Now().Add(d), hard: hard}
	if hard {
		time.AfterFunc(d+time.Second, func() { p.mu.Lock(); p.publish(); p.mu.Unlock() })
	}
	p.hangup(v)
	v.tell(map[string]any{"ev": "ended", "wait": int(d.Seconds()), "hard": hard})
	delete(p.m, v.key())
	log.Printf("Sitzung am PC beendet: %s", v.host)
	cs := make([]net.Conn, 0, len(v.conns))
	for c := range v.conns {
		cs = append(cs, c)
	}
	v.conns = map[net.Conn]string{}
	time.AfterFunc(250*time.Millisecond, func() { // die Nachricht soll noch ankommen
		for _, c := range cs {
			c.Close()
		}
		if v.sid != "" && p.drop != nil {
			p.drop(v.sid)
		}
	})
	v.rights.setControl(false) // wirkt sofort
}

func (p *people) endAll() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, v := range p.here() {
		p.end(v, 0)
	}
	p.publish()
	p.watchKey()
}

var errRemote = errors.New("Das muss jemand direkt am PC tun, nicht über die Fernsteuerung.")

// limit ändert die Rechte. Mehr erlauben kann nur jemand vor Ort.
func (p *people) limit(v *visitor, control, files, clip bool) error {
	r := v.rights
	more := control && !r.control.Load() || files && !r.files.Load() || clip && !r.clip.Load()
	if more && p.capped {
		return errors.New("Dieser PC erlaubt grundsätzlich nur Zusehen. Das lässt sich unter „Dieser PC“ ändern.")
	}
	if more && touched() {
		return errRemote
	}
	r.setControl(control)
	r.clip.Store(clip)
	if r.files.Swap(files) && !files {
		for c, t := range v.conns {
			if t == "files" {
				c.Close()
			}
		}
	}
	m := r.info()
	m["ev"] = "rights"
	v.tell(m)
	log.Printf("Rechte von %s: Bedienen %v, Dateien %v, Zwischenablage %v", v.host, control, files, clip)
	return nil
}

// ---- Chat ----

const chatMax = 2000

func (p *people) say(v *visitor, here bool, text string) error {
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > chatMax {
		return errors.New("Die Nachricht ist leer oder zu lang.")
	}
	l := chatLine{here, text, time.Now().UnixMilli()}
	if v.chat = append(v.chat, l); len(v.chat) > 200 {
		v.chat = v.chat[1:]
	}
	m := map[string]any{"ev": "chat", "id": v.id, "here": here, "text": text, "at": l.At}
	v.tell(m)
	b, _ := json.Marshal(m)
	p.toPanels(b)
	return nil
}

func (p *people) chatFrom(v *visitor, text string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if time.Since(v.chatAt) < 200*time.Millisecond { // nicht zuschütten lassen
		v.chatN++
	} else {
		v.chatN = 0
	}
	v.chatAt = time.Now()
	err := error(nil)
	if v.chatN > 10 {
		err = errors.New("Bitte etwas langsamer.")
	} else {
		err = p.say(v, false, text)
	}
	if err != nil {
		v.tell(map[string]any{"ev": "error", "text": err.Error()})
		return
	}
	go func() {
		if err := p.need(); err != nil {
			p.mu.Lock()
			defer p.mu.Unlock()
			v.tell(map[string]any{"ev": "error", "text": "Die Nachricht wird dort noch nicht angezeigt: " + err.Error()})
		}
	}()
}

// listen meldet den Steuerkanal eines Fensters an; darüber kommen Rechte, Chat und Anrufe.
func (p *people) listen(v *visitor, c *frameConn) func() {
	p.mu.Lock()
	defer p.mu.Unlock()
	v.ctl[c] = true
	if v.call != "" {
		v.tell(map[string]any{"ev": "call", "state": v.call})
	}
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if delete(v.ctl, c); len(v.ctl) == 0 {
			p.hangup(v)
		}
	}
}

// ---- Sprechen ----

func (p *people) setCall(v *visitor, s string) {
	if v.callT != nil {
		v.callT.Stop()
		v.callT = nil
	}
	v.call = s
	v.tell(map[string]any{"ev": "call", "state": s})
	if s == "in" || s == "out" {
		v.callT = time.AfterFunc(45*time.Second, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			if v.call == s {
				v.tell(map[string]any{"ev": "error", "text": "Niemand hat das Gespräch angenommen."})
				p.setCall(v, "")
			}
		})
	}
	p.publish()
}

func (p *people) hangup(v *visitor) {
	if v.voice != nil {
		v.voice.Close()
		v.voice = nil
	}
	if v.cam != nil {
		v.cam.Close()
		v.cam = nil
	}
	if v.call != "" {
		p.setCall(v, "")
	}
}

// callFrom: Der Besuch möchte sprechen, nimmt an oder legt auf.
func (p *people) callFrom(v *visitor, on bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case !on:
		p.hangup(v)
	case v.call == "out":
		p.setCall(v, "on")
	case v.call == "":
		p.setCall(v, "in")
		go func() {
			if err := p.need(); err != nil {
				p.mu.Lock()
				defer p.mu.Unlock()
				v.tell(map[string]any{"ev": "error", "text": "Sprechen geht gerade nicht: " + err.Error()})
				p.hangup(v)
			}
		}()
	}
}

// callHere: dasselbe aus Sicht des PCs. Ein Mikrofon öffnet nur, wer davor sitzt.
func (p *people) callHere(v *visitor, c *frameConn, on bool) error {
	if !on {
		p.hangup(v)
		return nil
	}
	if touched() {
		return errRemote
	}
	for _, x := range p.m {
		if x != v && x.call == "on" {
			p.hangup(x)
		}
	}
	p.talker = c
	if v.call == "in" {
		p.setCall(v, "on")
	} else if v.call == "" {
		p.setCall(v, "out")
	}
	return nil
}

// Kanäle eines Gesprächs: Art im Rahmen zur App, größter Rahmen, Platz in der Warteschlange
const (
	voiceKind, voiceMax = 1, 8 << 10
	camKind, camMax     = 2, 512 << 10
)

func (v *visitor) slot(kind byte) **frameConn {
	if kind == camKind {
		return &v.cam
	}
	return &v.voice
}

// serveTalk reicht Ton oder Webcam des Besuchs an die App weiter. Beides ist fertig kodiert.
func (p *people) serveTalk(c *frameConn, v *visitor, kind byte, most int) error {
	slot := v.slot(kind)
	p.mu.Lock()
	if v.call != "on" {
		p.mu.Unlock()
		return errors.New("kein Gespräch")
	}
	if *slot != nil {
		(*slot).Close()
	}
	defer c.startQueue(64)()
	*slot = c
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		if *slot == c {
			*slot = nil
		}
		p.mu.Unlock()
	}()
	for {
		b, err := c.readFrame(most)
		if err != nil {
			return err
		}
		p.mu.Lock()
		if v.call == "on" && *slot == c && p.panels[p.talker] {
			h := make([]byte, 5, 5+len(b))
			h[0] = kind
			binary.BigEndian.PutUint32(h[1:], uint32(v.id))
			p.talker.offer(append(h, b...))
		}
		p.mu.Unlock()
	}
}

// recFrom: Absprache einer gemeinsamen Aufnahme. Der Server reicht sie nur weiter; aufgenommen wird auf
// jedem Gerät für sich, und am PC erst, wenn dort jemand zustimmt.
func (p *people) recFrom(v *visitor, rec json.RawMessage) {
	if len(rec) == 0 || len(rec) > 16<<10 {
		return
	}
	b, _ := json.Marshal(map[string]any{"ev": "rec", "id": v.id, "name": v.name, "rec": rec})
	p.mu.Lock()
	n := len(p.panels)
	p.toPanels(b)
	p.mu.Unlock()
	if n > 0 {
		return
	}
	go func() {
		err := p.need()
		for i := 0; err == nil && i < 100; i++ { // die App startet gerade
			time.Sleep(200 * time.Millisecond)
			p.mu.Lock()
			if n = len(p.panels); n > 0 {
				p.toPanels(b)
			}
			p.mu.Unlock()
			if n > 0 {
				return
			}
		}
		if err == nil {
			err = errors.New("RemoteLink antwortet dort nicht.")
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		v.tell(map[string]any{"ev": "rec", "rec": map[string]any{"k": "no", "text": "Gemeinsam aufnehmen geht gerade nicht: " + err.Error()}})
	}()
}

// ---- Zeigen und Zeichnen ----

type drawing struct {
	Mon  string   `json:"monitor"`
	Kind string   `json:"kind"` // point, line, clear
	N    int      `json:"n"`    // Nummer des Strichs
	Col  int      `json:"col"`
	Keep bool     `json:"keep"`
	Pts  [][2]int `json:"pts"` // 0 … 10000 auf dem gezeigten Bild
}

// place rechnet das Bild „Alle Monitore“ auf einen einzelnen Monitor um.
func (d *drawing) place(ms []Monitor) (Monitor, bool) {
	if len(ms) == 0 {
		return Monitor{}, false
	}
	m := ms[0]
	for _, x := range ms {
		if x.Primary {
			m = x
		}
	}
	for _, x := range ms {
		if x.ID == d.Mon {
			m = x
		}
	}
	if d.Mon != "*" || len(d.Pts) == 0 {
		return m, true
	}
	x0, y0, x1, y1 := ms[0].X, ms[0].Y, ms[0].X+ms[0].W, ms[0].Y+ms[0].H
	for _, x := range ms {
		x0, y0, x1, y1 = min(x0, x.X), min(y0, x.Y), max(x1, x.X+x.W), max(y1, x.Y+x.H)
	}
	abs := func(p [2]int) (int, int) { return x0 + p[0]*(x1-x0)/10000, y0 + p[1]*(y1-y0)/10000 }
	ax, ay := abs(d.Pts[0])
	for _, x := range ms {
		if ax >= x.X && ax < x.X+x.W && ay >= x.Y && ay < x.Y+x.H {
			m = x
		}
	}
	for i, p := range d.Pts {
		x, y := abs(p)
		d.Pts[i] = [2]int{(x - m.X) * 10000 / max(1, m.W), (y - m.Y) * 10000 / max(1, m.H)}
	}
	return m, true
}

func (p *people) draw(v *visitor, d *drawing) {
	if d.Kind != "point" && d.Kind != "line" && d.Kind != "clear" || len(d.Pts) > 512 {
		return
	}
	for _, q := range d.Pts {
		if q[0] < 0 || q[0] > 10000 || q[1] < 0 || q[1] > 10000 {
			return
		}
	}
	m, ok := d.place(listMonitors())
	if !ok {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.panels) == 0 {
		go func() {
			err := p.need()
			p.mu.Lock()
			defer p.mu.Unlock()
			if err != nil && time.Since(v.drawErr) > 10*time.Second {
				v.drawErr = time.Now()
				v.tell(map[string]any{"ev": "error", "text": "Zeigen geht gerade nicht: " + err.Error()})
			}
		}()
		return
	}
	b, _ := json.Marshal(map[string]any{"ev": "draw", "id": v.id, "name": v.name, "area": m, "kind": d.Kind, "n": d.N, "col": d.Col, "keep": d.Keep, "pts": d.Pts})
	p.toPanels(b)
}

// ---- Die App auf diesem PC ----

func (p *people) servePanel(c *frameConn) error {
	defer c.startQueue(512)()
	p.mu.Lock()
	c.queue(p.state())
	for _, v := range p.here() {
		for _, l := range v.chat {
			b, _ := json.Marshal(map[string]any{"ev": "chat", "id": v.id, "here": l.Here, "text": l.Text, "at": l.At, "old": true})
			c.queue(b)
		}
	}
	p.panels[c] = true
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(p.panels, c)
		if p.talker == c {
			p.talker = nil
			for _, v := range p.m {
				if v.call == "on" || v.call == "out" {
					p.hangup(v)
				}
			}
		}
	}()
	for {
		b, err := c.readFrame(1 << 20)
		if err != nil {
			return err
		}
		if len(b) > 5 && (b[0] == voiceKind || b[0] == camKind) {
			p.mu.Lock()
			if v := p.find(int(binary.BigEndian.Uint32(b[1:]))); v != nil && v.call == "on" && p.talker == c {
				if to := *v.slot(b[0]); to != nil {
					to.offer(b[5:])
				}
			}
			p.mu.Unlock()
			continue
		}
		var m struct {
			Op                   string `json:"op"`
			ID                   int    `json:"id"`
			Minutes              int    `json:"minutes"`
			Control, Files, Clip bool
			On                   bool            `json:"on"`
			Text                 string          `json:"text"`
			Host                 string          `json:"host"`
			N                    int             `json:"n"`
			Rec                  json.RawMessage `json:"rec"`
		}
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		p.mu.Lock()
		err = nil
		v := p.find(m.ID)
		switch {
		case m.Op == "gate": // Kamera, Mikrofon, Aufnahme: sitzt wirklich jemand davor?
			j, _ := json.Marshal(map[string]any{"ev": "gate", "n": m.N, "ok": !touched()})
			c.queue(j)
		case m.Op == "unbar":
			if touched() {
				err = errRemote
			} else {
				delete(p.bars, m.Host)
			}
			p.publish()
		case v == nil:
		case m.Op == "end":
			p.end(v, time.Duration(max(0, min(m.Minutes, 24*60)))*time.Minute)
			p.publish()
			p.watchKey()
		case m.Op == "rights":
			err = p.limit(v, m.Control, m.Files, m.Clip)
			p.publish()
		case m.Op == "chat":
			err = p.say(v, true, m.Text)
		case m.Op == "rec" && len(m.Rec) > 0:
			v.tell(map[string]any{"ev": "rec", "rec": m.Rec})
		case m.Op == "call":
			err = p.callHere(v, c, m.On)
			p.publish()
		}
		if err != nil {
			j, _ := json.Marshal(map[string]any{"ev": "error", "text": err.Error()})
			c.queue(j)
		}
		p.mu.Unlock()
	}
}

// startQueue verschickt Nachrichten nebenher, damit niemand auf ein langsames Gerät wartet.
func (c *frameConn) startQueue(n int) func() {
	c.q = make(chan []byte, n)
	stop := make(chan struct{})
	go func() {
		for {
			select {
			case b := <-c.q:
				if c.writeFrame(b) != nil {
					c.Close()
					return
				}
			case <-stop:
				return
			}
		}
	}()
	return func() { close(stop) }
}

// offer wirft bei Stau weg, statt die Verbindung zu beenden. Für Ton.
func (c *frameConn) offer(b []byte) {
	select {
	case c.q <- b:
	default:
	}
}
