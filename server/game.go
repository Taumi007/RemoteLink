//go:build !mini

package main

// Spielemodus: ein eigener Kanal nur für bewegtes Bild, ohne Kacheln und ohne feste Bildrate. Jedes Bild
// trägt seine Messwerte mit, damit die App zeigen kann, wo die Zeit bleibt.
//
// Zur App: Rahmen mit Art voran (0 JSON, 1 Bild, 2 Fülldaten der Analyse).
// Von der App: JSON, oder binär 1 = Maus mit Abstand (Maske, dx, dy, Rad), 2 = Controller (Nummer, 12 Byte Zustand).

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"sync"
	"sync/atomic"
	"time"
)

type gameWish struct {
	Codecs  byte   `json:"codecs"`
	Height  int    `json:"height"` // 0 = wie der Monitor
	FPS     int    `json:"fps"`    // 0 = wie der Monitor
	Kbit    int    `json:"kbit"`   // 0 = selbst wählen und bei Stau anpassen
	Quality int    `json:"quality"`
	Monitor string `json:"monitor"`
}

type gamePacket struct {
	data             []byte
	key              bool
	still            bool    // Wiederholung eines stehenden Bildes, damit es scharf wird
	at               float64 // Uhr des Servers in ms: seit wann das Bild am Monitor steht
	wait, conv, encd float32 // ms: bis zur Abholung, Umrechnen, Kodieren
}

type gameInfo struct {
	Kbit  int    `json:"-"` // mehr schafft der Encoder nicht, 0 = unbekannt
	Codec byte   `json:"codec"`
	HW    bool   `json:"hw"`
	GPU   bool   `json:"gpu"` // Bild bleibt auf der Grafikkarte
	Name  string `json:"name"`
	W     int    `json:"w"`
	H     int    `json:"h"`
	FPS   int    `json:"fps"`
	Hz    int    `json:"hz"`
	Why   string `json:"why,omitempty"`  // warum nicht über die Grafikkarte
	Link  int    `json:"link,omitempty"` // Mbit/s der Netzwerkkarte hier
	Need  int    `json:"need,omitempty"` // Mbit/s, die diese Einstellung höchstens braucht
}

// gameSource nimmt auf und kodiert. run endet bei Fehlern oder wenn stop zu ist; gate liefert false, wenn
// gerade kein Bild gebraucht wird, out bekommt fertige Pakete in Reihenfolge.
type gameSource interface {
	info() gameInfo
	run(stop chan struct{}, gate func() bool, out func(gamePacket)) error
	key()
	setRate(kbit int)
	hurry()                  // das Gegenüber zeigt ein Bild erst, wenn das nächste kommt
	sync(period, at float64) // Takt des Bildschirms in der App
	behind() int             // so viele Bilder hält der Encoder zurück
	composed() int           // so viele Bilder hat der PC seit der letzten Frage gezeichnet, -1 = unbekannt
	close()
}

var gameStart = time.Now()

func gameClock() float64             { return gameMs(time.Since(gameStart)) }
func gameMs(d time.Duration) float64 { return float64(d) / 1e6 }

var errGameSize = errors.New("andere Auflösung")

// gameSize verkleinert auf die gewünschte Höhe, nie größer als der Monitor und immer gerade.
func gameSize(w, h, want int) (int, int) {
	if want > 0 && want < h {
		w, h = w*want/h, want
	}
	return max(128, w&^1), max(128, h&^1)
}

func gameRate(w, h, fps, q int) int { // kbit/s
	r := float64(w*h) / 1000 * 60 * 0.14 * math.Pow(float64(max(fps, 24))/60, 0.7)
	if q >= 8 {
		r *= 1.75
	} else if q <= 4 {
		r *= 0.35
	}
	return min(max(int(r), 2000), 300000)
}

// gameFlow: was unterwegs ist. Gebremst wird vor dem Kodieren, denn ein kodiertes Bild darf nicht fehlen.
type gameFlow struct {
	mu   sync.Mutex
	sent []time.Time
	low  time.Duration
	skip int
	max  int // höchstens so viele Bilder unterwegs, 0 = 16
}

func (f *gameFlow) ack(now time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sent) == 0 {
		return
	}
	d := now.Sub(f.sent[0])
	f.sent = f.sent[1:]
	if f.low == 0 || d < f.low {
		f.low = d
	} else {
		f.low += (d - f.low) / 300
	}
}
func (f *gameFlow) out(now time.Time) { f.mu.Lock(); f.sent = append(f.sent, now); f.mu.Unlock() }
func (f *gameFlow) room(now time.Time) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sent) > 0 && now.Sub(f.sent[0]) > 2*time.Second { // Bestätigungen verloren: nicht ewig warten
		f.sent = nil
	}
	n := 16
	if f.max > 0 {
		n = f.max
	}
	return len(f.sent) == 0 || len(f.sent) < n && now.Sub(f.sent[0]) < f.low+30*time.Millisecond
}

type gameSession struct {
	c     *frameConn
	mu    sync.Mutex
	wish  gameWish
	fresh chan struct{} // neuer Wunsch
	src   gameSource
	flow  gameFlow
	rate  int
	top   int
	fps   int
	calm  time.Time
	busy  int
	busyT time.Time
	lid   int           // bis hierher, seit die App nicht mehr nachkam
	lidT  time.Time     // und so lange
	lidD  time.Duration // jedes Mal länger, damit es nicht ständig neu stockt
	n     uint32
	sent  atomic.Int32
	bytes atomic.Int64
	skips atomic.Int32
}

func (g *gameSession) json(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return g.c.writeFrame(append([]byte{0}, b...))
}

func serveGame(c *frameConn, may *rights) error {
	keepAwake(true)
	defer keepAwake(false)
	defer gameBoost()()
	g := &gameSession{c: c, fresh: make(chan struct{}, 1)}
	if err := c.readJSON(&g.wish, 1<<16); err != nil {
		return err
	}
	stop := make(chan struct{})
	errc := make(chan error, 1)
	go func() { errc <- g.reader(may); close(stop) }()
	go g.report(stop)
	go g.cursor(stop)
	err := g.loop(stop)
	c.Close()
	if e := <-errc; err == nil {
		err = e
	}
	return err
}

func (g *gameSession) loop(stop chan struct{}) error {
	fails, noGPU, empty := 0, "", 0
	for {
		select {
		case <-stop:
			return nil
		default:
		}
		g.mu.Lock()
		w := g.wish
		g.mu.Unlock()
		why := noGPU
		if why == "" && fails > 12 {
			why = "Aufnahme über die Grafikkarte nicht möglich"
		}
		src, err := newGameSource(w, why)
		if err != nil {
			// z. B. Sperrbildschirm oder Auflösungswechsel: gleich noch einmal
			if fails++; fails > 20 {
				g.json(map[string]any{"error": err.Error()})
				return err
			}
			select {
			case <-stop:
			case <-time.After(250 * time.Millisecond):
			}
			continue
		}
		i := src.info()
		g.mu.Lock()
		g.src, g.top, g.calm, g.busy = src, w.Kbit, time.Now(), 0
		if g.top == 0 {
			g.top = gameRate(i.W, i.H, i.FPS, w.Quality)
		}
		if i.Kbit > 0 {
			g.top = min(g.top, i.Kbit)
		}
		g.rate, g.fps, g.lid, g.lidD = g.top, i.FPS, 0, 0
		g.flow.mu.Lock()
		g.flow.sent, g.flow.max = nil, 0
		if src.info().Codec >= codecRaw {
			g.flow.max = 2 // große Bilder dürfen sich nicht stauen
		}
		g.flow.mu.Unlock()
		g.mu.Unlock()
		src.setRate(g.rate)
		i.Link, i.Need = linkMbit(g.c.Conn), g.rate/1000
		if i.Codec >= codecRaw {
			i.Need = rawMbit(i.Codec, i.W, i.H, i.FPS)
		}
		log.Printf("Spielemodus: %s, %dx%d, %d Bilder/s, %d kbit/s, Hardware %v, auf der Grafikkarte %v %s", i.Name, i.W, i.H, i.FPS, g.rate, i.HW, i.GPU, i.Why)
		g.json(map[string]any{"info": i, "kbit": g.rate})
		part := make(chan struct{})
		var once sync.Once
		end := func() { once.Do(func() { close(part) }) }
		quit := make(chan struct{})
		go func() {
			select {
			case <-stop:
			case <-g.fresh:
			case <-quit:
			}
			end()
		}()
		first, began, was := true, time.Now(), g.n
		err = src.run(part, g.gate, func(p gamePacket) { g.emit(i, p, first); first = false })
		close(quit)
		g.mu.Lock()
		g.src = nil
		g.mu.Unlock()
		src.close()
		log.Printf("Spielemodus: %d Bilder in %v gesendet, Ende: %v", g.n-was, time.Since(began).Round(time.Second/10), err)
		if errors.Is(err, errGameSize) { // Auflösungswechsel; ohne ein einziges Bild stimmt etwas anderes nicht
			if empty++; g.n != was {
				empty = 0
			}
			if empty >= 5 {
				empty, err = 0, fmt.Errorf("Aufnahme bricht immer gleich ab: %v", err)
				if i.GPU {
					noGPU = err.Error()
				}
			} else {
				time.Sleep(time.Duration(empty) * 100 * time.Millisecond)
			}
		}
		if err != nil && !errors.Is(err, errGameSize) {
			log.Printf("Spielemodus: %v", err)
			if time.Since(began) > 10*time.Second {
				fails = 0
			}
			if fails++; i.GPU && fails >= 2 {
				noGPU, fails = err.Error(), 0
			} else if fails > 20 {
				g.json(map[string]any{"error": err.Error()})
				return err
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
}

// lower senkt die Datenrate. Was dabei zu viel war, wird erst nach einer Weile wieder versucht. Aufruf mit g.mu.
func (g *gameSession) lower(now time.Time) {
	r := max(1500, g.rate*7/10)
	if g.src == nil || r >= g.rate {
		return
	}
	g.lid, g.lidD = r*11/10, min(max(2*g.lidD, time.Minute), 15*time.Minute)
	g.rate, g.busy, g.calm, g.lidT = r, 0, now, now.Add(g.lidD)
	g.src.setRate(r)
}

// limit ist die Datenrate, bis zu der es wieder hinaufgehen darf. Aufruf mit g.mu.
func (g *gameSession) limit(now time.Time) int {
	if g.lid > 0 && now.Before(g.lidT) {
		return min(g.top, g.lid)
	}
	return g.top
}

// gate fragt vor jedem Bild, ob Platz ist, und senkt bei Stau die Datenrate. Eine eingestellte gilt als Höchstwert.
func (g *gameSession) gate() bool {
	now := time.Now()
	ok := g.flow.room(now)
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.src == nil {
		return ok
	}
	if step := time.Second / time.Duration(max(1, g.fps)); !ok {
		if now.Sub(g.busyT) < step { // höchstens einmal je Bild zählen
			return ok
		}
		g.busyT = now
		g.skips.Add(1)
		if g.busy++; g.busy >= 12 {
			g.busy, g.calm = 0, now
			g.lower(now)
		}
	} else {
		if g.busy > 0 {
			g.busy--
		}
		if top := g.limit(now); g.rate < top && now.Sub(g.calm) > 4*time.Second {
			g.calm, g.rate = now, min(top, g.rate*5/4)
			g.src.setRate(g.rate)
		}
	}
	return ok
}

const gameHead = 1 + 4 + 2 + 4 + 8 + 12 + 8

func (g *gameSession) emit(i gameInfo, p gamePacket, first bool) {
	raw := len(p.data) > 1<<20 // große Bilder nicht noch einmal umkopieren
	size := 4 + gameHead + len(p.data)
	if raw {
		size = 4 + gameHead
	}
	b := make([]byte, 4+gameHead, size)
	g.n++
	h := b[4:]
	h[0] = 1
	binary.BigEndian.PutUint32(h[1:], g.n)
	h[5] = i.Codec
	for k, v := range []bool{p.key, first, i.HW, p.still} {
		if v {
			h[6] |= 1 << k
		}
	}
	binary.BigEndian.PutUint16(h[7:], uint16(i.W))
	binary.BigEndian.PutUint16(h[9:], uint16(i.H))
	binary.BigEndian.PutUint64(h[11:], math.Float64bits(p.at))
	for k, v := range []float32{p.wait, p.conv, p.encd} {
		binary.BigEndian.PutUint32(h[19+4*k:], math.Float32bits(v))
	}
	binary.BigEndian.PutUint64(h[31:], math.Float64bits(gameClock()))
	if !raw {
		b = append(b, p.data...)
	}
	binary.BigEndian.PutUint32(b, uint32(gameHead+len(p.data)))
	g.flow.out(time.Now())
	g.sent.Add(1)
	g.bytes.Add(int64(4 + gameHead + len(p.data)))
	g.c.mu.Lock()
	defer g.c.mu.Unlock()
	g.c.SetWriteDeadline(time.Now().Add(20 * time.Second))
	_, err := g.c.Conn.Write(b)
	if err == nil && raw {
		_, err = g.c.Conn.Write(p.data)
	}
	if err != nil {
		g.c.Close()
	}
}

func (g *gameSession) report(stop chan struct{}) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	front, n := "", 0
	for {
		select {
		case <-stop:
			return
		case <-t.C:
		}
		g.mu.Lock()
		src, rate, top := g.src, g.rate, g.top
		comp, lag := -1, 0
		if src != nil {
			comp, lag = src.composed(), src.behind()
		}
		g.mu.Unlock()
		if n++; n%3 == 1 && src != nil {
			front = frontInfo()
		}
		g.json(map[string]any{"stat": map[string]any{"front": front, "composed": comp, "lag": lag, "sent": g.sent.Swap(0), "bytes": g.bytes.Swap(0), "skips": g.skips.Swap(0), "kbit": rate, "top": top}})
	}
}

// cursor meldet, ob der PC gerade einen Mauszeiger zeigt. Spiele verstecken ihn, dann fängt die App die Maus.
func (g *gameSession) cursor(stop chan struct{}) {
	was := true
	for {
		select {
		case <-stop:
			return
		case <-time.After(150 * time.Millisecond):
		}
		if on := cursorVisible(); on != was {
			was = on
			g.json(map[string]any{"cursor": on})
		}
	}
}

func (g *gameSession) reader(may *rights) error {
	pads := newPads(func(n int, big, small byte) { g.json(map[string]any{"rumble": []int{n, int(big), int(small)}}) })
	defer pads.close()
	in := newGate(may, func() Input { return newInput(nil) })
	in.off = func() {
		for i := 0; i < 4; i++ {
			pads.remove(i)
		}
	}
	defer in.ReleaseAll()
	told := false
	var pr prober
	defer func() {
		if pr != nil {
			pr.close()
		}
	}()
	for {
		b, err := g.c.readFrame(1 << 16)
		if err != nil {
			return err
		}
		if len(b) == 0 {
			continue
		}
		switch b[0] {
		case 1:
			if len(b) >= 11 {
				i16 := func(o int) int { return int(int16(binary.BigEndian.Uint16(b[o:]))) }
				in.Move(i16(1), i16(3), i16(5))
				if x, y := i16(7), i16(9); x != 0 || y != 0 {
					in.Wheel(x, y)
				}
			}
			continue
		case 2:
			if !may.look() && len(b) >= 14 && b[1] < 4 {
				if err := pads.set(int(b[1]), b[2:14]); err != nil && !told {
					told = true
					g.json(map[string]any{"pad": err.Error()})
				}
			}
			continue
		case 3:
			if len(b) >= 2 {
				pads.remove(int(b[1]))
			}
			continue
		}
		var m struct {
			Op     string   `json:"op"`
			T      float64  `json:"t"`
			N      int      `json:"n"`
			Period float64  `json:"period"`
			At     float64  `json:"at"`
			Wish   gameWish `json:"wish"`
		}
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		switch m.Op {
		case "ack":
			g.flow.ack(time.Now())
		case "ping":
			g.json(map[string]any{"pong": m.T, "now": gameClock()})
		case "key":
			g.mu.Lock()
			if g.src != nil {
				g.src.key()
			}
			g.mu.Unlock()
		case "hold":
			g.mu.Lock()
			if g.src != nil {
				g.src.hurry()
			}
			g.mu.Unlock()
		case "beat": // wann der Bildschirm in der App Bilder braucht
			g.mu.Lock()
			if g.src != nil {
				g.src.sync(m.Period, m.At)
			}
			g.mu.Unlock()
		case "slow": // die App kommt mit dem Dekodieren nicht nach
			g.mu.Lock()
			g.lower(time.Now())
			g.mu.Unlock()
		case "unslow": // daran lag es nicht
			g.mu.Lock()
			if g.src != nil && g.rate < g.top {
				g.rate, g.lid, g.lidD = g.top, 0, 0
				g.src.setRate(g.rate)
			}
			g.mu.Unlock()
		case "probe-on": // Messfenster für die Eingabe zeigen
			if pr != nil || may.look() {
				continue
			}
			g.mu.Lock()
			mon := g.wish.Monitor
			g.mu.Unlock()
			p, at, err := newProber(mon)
			if err != nil {
				g.json(map[string]any{"probeErr": err.Error()})
				continue
			}
			pr = p
			g.json(map[string]any{"probe": at})
		case "probe": // klicken; gemeldet wird, wann der Klick hier war und wann das Fenster ihn bekam
			if pr != nil {
				got := gameClock()
				if done, err := pr.hit(); err != nil {
					g.json(map[string]any{"probeErr": err.Error()})
				} else {
					g.json(map[string]any{"hit": m.N, "got": got, "done": done})
				}
			}
		case "probe-off":
			if pr != nil {
				pr.close()
				pr = nil
			}
		case "wish":
			g.mu.Lock()
			g.wish = m.Wish
			g.mu.Unlock()
			select {
			case g.fresh <- struct{}{}:
			default:
			}
		}
	}
}

// ---- Aufnahme über den Prozessor: wenn die Grafikkarte nicht mitspielt ----

type cpuGame struct {
	pacer
	cap  Capturer
	enc  videoEncoder
	i    gameInfo
	sw   int
	sh   int
	nv   []byte
	pix  []byte
	want atomic.Bool
	comp atomic.Int32
}

func newCPUGame(w gameWish, why string) (gameSource, error) {
	c := newCapturer(w.Monitor, false)
	sw, sh, _, err := c.Grab()
	if err != nil {
		c.Close()
		return nil, err
	}
	g := &cpuGame{cap: c, sw: sw, sh: sh}
	g.i = gameInfo{Hz: monitorHz(w.Monitor), Why: why}
	g.i.W, g.i.H = gameSize(sw, sh, w.Height)
	g.i.FPS = vmon.rate(w.FPS, g.i.Hz)
	if w.Codecs&(codecRaw|codecRaw12) != 0 {
		if g.i.Codec = codecRaw; w.Codecs&codecRaw == 0 {
			g.i.Codec = codecRaw12
			g.nv = make([]byte, g.i.W*g.i.H*3/2)
		}
		if g.i.W*g.i.H*4 > 60<<20 {
			c.Close()
			return nil, errors.New("für unkomprimierte Bilder ist die Auflösung zu groß")
		}
		g.i.Name, g.i.HW, g.i.Why = "unkomprimiert", true, ""
		return g, nil
	}
	kbit := w.Kbit
	if kbit == 0 {
		kbit = gameRate(g.i.W, g.i.H, g.i.FPS, w.Quality)
	}
	g.enc, err = newVideoEncoder(g.i.W, g.i.H, g.i.FPS, kbit, w.Codecs)
	if err != nil && w.Codecs&codecH264 == 0 {
		g.i.Why += "; H.265 geht dort nicht: " + err.Error()
		g.enc, err = newVideoEncoder(g.i.W, g.i.H, g.i.FPS, kbit, codecH264)
	}
	if err != nil {
		c.Close()
		return nil, err
	}
	g.i.Codec, g.i.HW, g.i.Name = g.enc.Info()
	g.nv = make([]byte, g.i.W*g.i.H*3/2)
	return g, nil
}

func (g *cpuGame) info() gameInfo { return g.i }
func (g *cpuGame) key()           { g.want.Store(true) }
func (g *cpuGame) setRate(kbit int) {
	if g.enc != nil {
		g.enc.SetRate(kbit)
	}
}
func (g *cpuGame) composed() int { return int(g.comp.Swap(0)) }
func (g *cpuGame) hurry()        {} // schiebt ohnehin mit voller Bildrate nach
func (g *cpuGame) behind() int   { return 0 }
func (g *cpuGame) close() {
	if g.enc != nil {
		g.enc.Close()
	}
	g.cap.Close()
}

func (g *cpuGame) run(stop chan struct{}, gate func() bool, out func(gamePacket)) error {
	step := time.Second / time.Duration(g.i.FPS)
	raw, last, full := g.enc == nil, time.Time{}, step
	if raw {
		step /= 3 // öfter nachsehen, statt bis zu ein ganzes Bild zu verlieren; gesendet wird trotzdem höchstens mit der Bildrate
	}
	g.start(step)
	first, still, misses := true, 0, 0
	var prev []byte
	for {
		select {
		case <-stop:
			return nil
		default:
		}
		if d := time.Until(g.next); d > 0 {
			time.Sleep(d)
		}
		g.advance(time.Now())
		if raw && time.Since(last) < full*9/10 || !gate() {
			continue
		}
		t0 := time.Now()
		w, h, pix, err := g.cap.Grab()
		if err != nil {
			return err
		}
		if w != g.sw || h != g.sh {
			return errGameSize
		}
		if g.i.Codec == codecRaw {
			opaque(pix)
		}
		same := prev != nil && bytes.Equal(prev, pix)
		if same {
			if still++; (raw || still > 8) && !g.want.Load() {
				continue
			}
		} else {
			still = 0
			g.comp.Add(1)
			prev = append(prev[:0], pix...)
		}
		t1 := time.Now()
		if raw {
			if w != g.i.W || h != g.i.H {
				g.pix = shrink(g.pix, pix, w, h, g.i.W, g.i.H)
				pix, w = g.pix, g.i.W
			}
			if g.i.Codec == codecRaw12 {
				toNV12(g.nv, pix, w, g.i.W, g.i.H)
				pix = g.nv
			}
			g.want.Store(false)
			first, last = false, t0
			out(gamePacket{data: pix, key: true, still: same, at: gameMs(t0.Sub(gameStart)), wait: float32(gameMs(t1.Sub(t0))), conv: float32(gameMs(time.Since(t1)))})
			continue
		}
		if w != g.i.W || h != g.i.H {
			g.pix = shrink(g.pix, pix, w, h, g.i.W, g.i.H)
			toNV12(g.nv, g.pix, g.i.W, g.i.W, g.i.H)
		} else {
			toNV12(g.nv, pix, w, w, h)
		}
		t2 := time.Now()
		data, key, err := g.enc.Encode(g.nv, g.want.Swap(false) || first)
		if err != nil {
			return err
		}
		if len(data) == 0 || first && !key {
			if misses++; misses > 100 {
				return errors.New("Encoder liefert keine Bilder")
			}
			if first {
				g.want.Store(true)
			}
			continue
		}
		first, misses = false, 0
		out(gamePacket{data: data, key: key, still: same, at: gameMs(t0.Sub(gameStart)), wait: float32(gameMs(t1.Sub(t0))), conv: float32(gameMs(t2.Sub(t1))), encd: float32(gameMs(time.Since(t2)))})
		if m, ok := g.enc.(interface{ More() ([]byte, bool) }); ok {
			for data, key = m.More(); len(data) > 0; data, key = m.More() {
				out(gamePacket{data: data, key: key, still: true, at: gameMs(t0.Sub(gameStart))})
			}
		}
	}
}

// shrink verkleinert BGRX mit gemittelten Nachbarn, auf mehrere Kerne verteilt.
func shrink(dst, src []byte, w, h, nw, nh int) []byte {
	if len(dst) != nw*nh*4 {
		dst = make([]byte, nw*nh*4)
	}
	xs := make([]int, nw)
	xf := make([]uint32, nw)
	for x := range xs {
		p := (x*2 + 1) * w * 128 / nw
		p = max(0, p-128)
		xs[x], xf[x] = min(p>>8, w-2), uint32(p&255)
	}
	var wg sync.WaitGroup
	const parts = 8
	for k := 0; k < parts; k++ {
		wg.Add(1)
		go func(a, b int) {
			defer wg.Done()
			for y := a; y < b; y++ {
				p := max(0, (y*2+1)*h*128/nh-128)
				sy, fy := min(p>>8, h-2), uint32(p&255)
				r0, r1 := src[sy*w*4:(sy+1)*w*4], src[(sy+1)*w*4:(sy+2)*w*4]
				d := dst[y*nw*4 : (y+1)*nw*4]
				for x := 0; x < nw; x++ {
					o, fx := xs[x]*4, xf[x]
					for c := 0; c < 3; c++ {
						t := uint32(r0[o+c])*(256-fx) + uint32(r0[o+4+c])*fx
						u := uint32(r1[o+c])*(256-fx) + uint32(r1[o+4+c])*fx
						d[x*4+c] = byte((t*(256-fy) + u*fy) >> 16)
					}
				}
			}
		}(nh*k/parts, nh*(k+1)/parts)
	}
	wg.Wait()
	return dst
}

// ---- Analyse: was Leitung, Verschlüsselung und Encoder höchstens schaffen ----

type benchCase struct {
	Codec byte    `json:"codec"`
	Name  string  `json:"name"`
	W     int     `json:"w"`
	H     int     `json:"h"`
	GPU   bool    `json:"gpu"`
	HW    bool    `json:"hw"`
	FPS   float64 `json:"fps"`
	Ms    float64 `json:"ms"`
	Err   string  `json:"err,omitempty"`
	CPU   bool    `json:"cpu"`
	Full  bool    `json:"full"`  // volle Auflösung
	Kbit  int     `json:"kbit"`  // 0 = automatisch
	Bytes int     `json:"bytes"` // je Bild
	Lag   int     `json:"lag"`   // so viele Bilder hält der Encoder zurück
}

// rawMbit: so viel braucht ein unkomprimiertes Bild samt Verschlüsselung
func rawMbit(codec byte, w, h, fps int) int {
	n := float64(w*h) * 4
	if codec == codecRaw12 {
		n = float64(w*h) * 1.5
	}
	return int(n * 8 * float64(fps) * 1.03 / 1e6)
}

// benchRaw schickt eine Sekunde lang unkomprimierte Bilder; die App zeichnet und bestätigt jedes.
func (g *gameSession) benchRaw(codec byte, w, h int, full bool) error {
	pix, nv := benchPicture(w, h+256), []byte(nil)
	if codec == codecRaw12 {
		nv = make([]byte, w*h*3/2)
	}
	buf := make([]byte, w*h*4)
	g.json(map[string]any{"raw": benchCase{Codec: codec, Name: "unkomprimiert", W: w, H: h, HW: true, CPU: true, Full: full}})
	var ack struct{}
	open, n, conv := 0, 0, time.Duration(0)
	for t := time.Now(); time.Since(t) < time.Second || open > 0; {
		if open < 2 && time.Since(t) < time.Second {
			s := time.Now()
			d := buf
			copy(d, pix[(n*8%256)*w*4:]) // wie das Abholen von der Grafikkarte
			if nv != nil {
				toNV12(nv, d, w, w, h)
				d = nv
			}
			conv += time.Since(s)
			g.emit(gameInfo{Codec: codec, W: w, H: h}, gamePacket{data: d, key: true, at: gameMs(s.Sub(gameStart)), conv: float32(gameMs(time.Since(s)))}, n == 0)
			n, open = n+1, open+1
			continue
		}
		if err := g.c.readJSON(&ack, 1<<16); err != nil {
			return err
		}
		open--
	}
	g.json(map[string]any{"rawEnd": n, "ms": gameMs(conv) / float64(max(1, n))})
	return g.c.readJSON(&ack, 1<<16)
}

// opaque setzt das ungenutzte vierte Byte auf 255: Mit 0 stellt Chromium die Farben falsch dar. Meist ist
// es schon gesetzt, dann bleibt es bei der Stichprobe.
func opaque(p []byte) {
	ok := true
	for i := 3; i < len(p); i += 4099 * 4 {
		ok = ok && p[i] == 255
	}
	if ok {
		return
	}
	for i := 3; i < len(p); i += 4 {
		p[i] = 255
	}
}

// prober misst den Weg einer Eingabe: ein kleines Fenster, das bei jedem Klick zwischen Schwarz und Weiß wechselt
type prober interface {
	hit() (float64, error) // klickt und liefert, wann das Fenster den Klick bekommen hat
	close()
}
type probeAt struct {
	X int `json:"x"` // auf dem Monitor
	Y int `json:"y"`
	S int `json:"s"`
	W int `json:"w"` // Größe des Monitors
	H int `json:"h"`
}

func serveBench(c *frameConn) error {
	defer gameBoost()()
	g := &gameSession{c: c}
	var w gameWish
	if err := c.readJSON(&w, 1<<16); err != nil {
		return err
	}
	// Leitung samt Verschlüsselung: eine Sekunde lang so viel wie möglich
	junk := make([]byte, 1<<18)
	for i := range junk {
		junk[i] = byte(i * 7)
	}
	junk[0] = 2
	_, mh := monitorSize(w.Monitor)
	g.json(map[string]any{"step": "netz", "hz": monitorHz(w.Monitor), "h": mh &^ 1})
	t0, n := time.Now(), 0
	for time.Since(t0) < time.Second {
		if err := c.writeFrame(junk); err != nil {
			return err
		}
		n += len(junk)
	}
	mbit := float64(n) * 8 / 1000 / gameMs(time.Since(t0))
	g.json(map[string]any{"net": n, "ms": gameMs(time.Since(t0)), "crypt": cryptSpeed(), "link": linkMbit(c.Conn)})
	var ack struct{}
	if err := c.readJSON(&ack, 1<<16); err != nil { // App hat alles bekommen
		return err
	}
	sw, sh := monitorSize(w.Monitor)
	heights := []int{0}
	for _, h := range []int{1440, 1080, 720} {
		if h < sh {
			heights = append(heights, h)
		}
	}
	try := func(q gameWish, cpu bool) (bool, error) {
		r := benchEncoder(q, cpu)
		r.CPU, r.Kbit, r.Full = !r.GPU, q.Kbit, q.Height == 0
		clip, size := r.clip, 0
		for i, p := range clip { // sehr hohe Datenraten: nicht hunderte MB verschicken
			if size += len(p.data); size > 64<<20 && i > 10 {
				clip = clip[:i]
				break
			}
		}
		if len(clip) > 0 {
			r.Bytes = size / len(clip)
		}
		g.json(map[string]any{"enc": r.benchCase, "frames": len(clip)})
		for i, p := range clip {
			g.emit(gameInfo{Codec: q.Codecs, W: r.W, H: r.H}, p, i == 0)
		}
		return r.GPU, c.readJSON(&ack, 1<<16)
	}
	for _, codec := range []byte{codecHEVC, codecH264} {
		if w.Codecs&codec == 0 {
			continue
		}
		gpu := false
		for _, height := range heights {
			q := w
			q.Codecs, q.Height, q.Kbit = codec, height, 0
			ok, err := try(q, false)
			if err != nil {
				return err
			}
			gpu = gpu || ok
		}
		if !gpu {
			continue
		}
		q := w
		for _, kbit := range []int{300000, 600000, 1000000, 2000000} { // höhere Datenraten, falls die Leitung sie trägt
			if q.Codecs, q.Height, q.Kbit = codec, 0, kbit; float64(kbit) < mbit*700 {
				if _, err := try(q, false); err != nil {
					return err
				}
			}
		}
		q.Kbit = 0
		if _, err := try(q, true); err != nil { // zum Vergleich über den Prozessor
			return err
		}
	}
	if w.Codecs&codecRaw != 0 {
		for _, codec := range []byte{codecRaw, codecRaw12} {
			for _, height := range heights {
				rw, rh := gameSize(sw, sh, height)
				if rw*rh*4 > 60<<20 {
					continue
				}
				if err := g.benchRaw(codec, rw, rh, height == 0); err != nil {
					return err
				}
			}
		}
	}
	return g.json(map[string]any{"done": true})
}

type benchResult struct {
	benchCase
	clip []gamePacket
}

// cryptSpeed misst AES-GCM auf einem Kern in GB/s.
func cryptSpeed() float64 {
	b, _ := aes.NewCipher(make([]byte, 16))
	a, _ := cipher.NewGCM(b)
	buf, nonce := make([]byte, 1<<14, 1<<14+32), make([]byte, 12)
	t, n := time.Now(), 0
	for time.Since(t) < 50*time.Millisecond {
		for i := 0; i < 64; i++ {
			a.Seal(buf[:0], nonce, buf[:1<<14], nil)
			n += 1 << 14
		}
	}
	return float64(n) / time.Since(t).Seconds() / 1e9
}

// benchCPU kodiert ein bewegtes Testbild so schnell es geht, umgerechnet vom Prozessor.
func benchCPU(w gameWish) (r benchResult) {
	sw, sh := monitorSize(w.Monitor)
	r.Codec = w.Codecs
	r.W, r.H = gameSize(sw, sh, w.Height)
	kbit := w.Kbit
	if kbit == 0 {
		kbit = gameRate(r.W, r.H, 60, w.Quality)
	}
	e, err := newVideoEncoder(r.W, r.H, 60, kbit, w.Codecs)
	if err != nil {
		r.Err = err.Error()
		return
	}
	defer e.Close()
	_, r.HW, r.Name = e.Info()
	pix, nv := benchPicture(r.W, r.H+256), make([]byte, r.W*r.H*3/2)
	t, n, last := time.Now(), 0, time.Duration(0)
	for time.Since(t) < 900*time.Millisecond && n < 600 {
		s := time.Now()
		toNV12(nv, pix[(n*8%256)*r.W*4:], r.W, r.W, r.H)
		b, key, err := e.Encode(nv, n == 0)
		if err != nil {
			r.Err = err.Error()
			return
		}
		last += time.Since(s)
		n++
		for m, _ := e.(interface{ More() ([]byte, bool) }); len(b) > 0; b, key = m.More() {
			if len(r.clip) < 90 {
				r.clip = append(r.clip, gamePacket{data: b, key: key})
			}
			if m == nil {
				break
			}
		}
	}
	r.FPS, r.Ms = float64(n)/time.Since(t).Seconds(), gameMs(last)/float64(n)
	return
}

func benchPicture(w, h int) []byte {
	p := make([]byte, w*h*4)
	s := uint32(1)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			o := (y*w + x) * 4
			if x%16 == 0 {
				s = s*1664525 + 1013904223
			}
			v := byte(s >> 27)
			p[o], p[o+1], p[o+2], p[o+3] = byte(x/8)+v, byte(y/4)+v, byte((x+y)/6), 255
		}
	}
	return p
}
