package main

// Video in der Fernsteuerung: Bereiche, die sich laufend bewegen, gehen als H.265/H.264 hinaus. Alles
// andere bleibt bei scharfen Kacheln; steht das Bild wieder, wird der Bereich verlustfrei nachgereicht.

import (
	"bytes"
	"encoding/binary"
	"log"
	"math/bits"
	"runtime"
	"sync"
	"time"
)

const (
	codecH264 = 1
	codecHEVC = 2
	// nur im Spielemodus: unkomprimiert, mit vollen Farben (BGRX) oder halber Farbauflösung (NV12)
	codecRaw   = 4
	codecRaw12 = 8

	encVideo = 0x524c5631 // eigene Kodierung im Bildstrom ("RLV1")

	videoLinger = 30 * time.Second // so lange bleibt der Encoder nach der letzten Bewegung bereit
)

// videoEncoder nimmt NV12 (BT.709, 16–235) und liefert je Bild höchstens ein Paket mit Startcodes.
type videoEncoder interface {
	Encode(nv12 []byte, key bool) (data []byte, isKey bool, err error)
	SetRate(kbit int)
	Info() (codec byte, hw bool, name string)
	Close()
}

type motionMap struct {
	tw, th int
	hist   []uint16
	hot    []bool
	stack  []int
	on     bool
	area   rect
	quiet  int
	since  time.Time
}

func newMotion(w, h int) *motionMap {
	tw, th := (w+tile-1)/tile, (h+tile-1)/tile
	return &motionMap{tw: tw, th: th, hist: make([]uint16, tw*th), hot: make([]bool, tw*th)}
}

// add verbucht die geänderten Kacheln eines Bildes und bestimmt den bewegten Bereich.
func (m *motionMap) add(changed []bool, w, h int, now time.Time) {
	for i, c := range changed {
		m.hist[i] <<= 1
		if c {
			m.hist[i] |= 1
		}
		m.hot[i] = bits.OnesCount16(m.hist[i]&0x3ff) >= 4
	}
	// Nur zusammenhängende größere Flächen zählen; Einfügemarke, Uhr oder Ladebalken bleiben Kacheln
	least := 12
	if m.on {
		least = 6
	}
	x0, y0, x1, y1 := 1<<30, 1<<30, 0, 0
	for i := range m.hot {
		if !m.hot[i] {
			continue
		}
		m.hot[i] = false
		m.stack = append(m.stack[:0], i)
		n, a0, b0, a1, b1 := 0, 1<<30, 1<<30, 0, 0
		for len(m.stack) > 0 {
			k := m.stack[len(m.stack)-1]
			m.stack = m.stack[:len(m.stack)-1]
			n++
			x, y := k%m.tw, k/m.tw
			a0, b0, a1, b1 = min(a0, x), min(b0, y), max(a1, x+1), max(b1, y+1)
			for ny := max(0, y-1); ny <= min(m.th-1, y+1); ny++ {
				for nx := max(0, x-1); nx <= min(m.tw-1, x+1); nx++ {
					if q := ny*m.tw + nx; m.hot[q] {
						m.hot[q] = false
						m.stack = append(m.stack, q)
					}
				}
			}
		}
		if n >= least {
			x0, y0, x1, y1 = min(x0, a0), min(y0, b0), max(x1, a1), max(y1, b1)
		}
	}
	if x1 == 0 {
		if m.quiet++; m.quiet > 6 {
			m.on = false
		}
		return
	}
	m.quiet = 0
	a := rect{x0 * tile, y0 * tile, min(w&^1, x1*tile) - x0*tile, min(h&^1, y1*tile) - y0*tile}
	if m.on && now.Sub(m.since) < 2*time.Second { // nicht bei jedem Bild springen
		bx, by := max(a.x+a.w, m.area.x+m.area.w), max(a.y+a.h, m.area.y+m.area.h)
		a.x, a.y = min(a.x, m.area.x), min(a.y, m.area.y)
		a.w, a.h = bx-a.x, by-a.y
	} else {
		m.since = now
	}
	m.on, m.area = true, a
}

func (r rect) hasTile(tx, ty int) bool {
	return tx*tile >= r.x && tx*tile < r.x+r.w && ty*tile >= r.y && ty*tile < r.y+r.h
}

// ---- Fluss: nie mehr unterwegs haben, als die Leitung zügig zustellt ----

type flow struct {
	sent []time.Time
	low  time.Duration // kürzeste Zeit bis zur Bestätigung
}

func (f *flow) out(now time.Time) { f.sent = append(f.sent, now) }
func (f *flow) ack(now time.Time) {
	if len(f.sent) == 0 {
		return
	}
	d := now.Sub(f.sent[0])
	f.sent = f.sent[1:]
	if f.low == 0 || d < f.low {
		f.low = d
	} else {
		f.low += (d - f.low) / 200 // Leitung hat sich geändert: langsam nachziehen
	}
}
func (f *flow) room(now time.Time) bool {
	return len(f.sent) == 0 || len(f.sent) < 10 && now.Sub(f.sent[0]) < f.low+70*time.Millisecond
}

// ---- Encoder samt Datenrate ----

type videoOut struct {
	mask   byte // was der Betrachter kann
	enc    videoEncoder
	w, h   int
	ready  chan videoEncoder
	failed bool
	first  bool
	rate   int
	top    int
	last   time.Time
	calm   time.Time
	busy   int
	nv     []byte
}

func videoRate(w, h, fps, q int) int { // kbit/s
	r := w * h / 1000 * fps * 11 / 100
	if q >= 8 {
		r = r * 7 / 4
	} else if q <= 4 {
		r = r * 35 / 100
	}
	return min(max(r, 1500), 80000)
}

func (v *videoOut) close() {
	if v.enc != nil {
		v.enc.Close()
		v.enc = nil
	}
	if ch := v.ready; ch != nil { // startet gerade noch
		v.ready = nil
		go func() {
			if e := <-ch; e != nil {
				e.Close()
			}
		}()
	}
}

// want sorgt für einen laufenden Encoder in der richtigen Größe. Bis er bereit ist, gibt es Kacheln.
func (v *videoOut) want(w, h, q int) bool {
	if v.failed || v.mask == 0 || w < 128 || h < 128 {
		return false
	}
	if v.w != w || v.h != h {
		v.close()
		v.w, v.h = w, h
	}
	if v.enc != nil {
		return true
	}
	if v.ready == nil {
		v.top = videoRate(w, h, 60, q)
		v.rate = v.top
		ch := make(chan videoEncoder, 1)
		v.ready = ch
		go func(m byte, r int) {
			e, err := newVideoEncoder(w, h, 60, r, m)
			if err != nil {
				log.Printf("Video in der Fernsteuerung nicht möglich: %v", err)
			}
			ch <- e
		}(v.mask, v.rate)
	}
	select {
	case e := <-v.ready:
		v.ready = nil
		if e == nil {
			v.failed = true
			return false
		}
		v.enc, v.first, v.calm = e, true, time.Now()
		_, hw, name := e.Info()
		log.Printf("Video in der Fernsteuerung: %s, %dx%d, Hardware %v", name, w, h, hw)
		return true
	default:
		return false
	}
}

func (v *videoOut) fast() bool {
	if v.enc == nil {
		return false
	}
	_, hw, _ := v.enc.Info()
	return hw || v.w*v.h <= 1920*1200 && runtime.NumCPU() >= 6
}

// congested passt die Datenrate an: bei Stau rasch herunter, danach langsam wieder hinauf.
func (v *videoOut) congested(yes bool, now time.Time) {
	if v.enc == nil {
		return
	}
	if yes {
		if v.busy++; v.busy >= 6 {
			v.busy, v.calm = 0, now
			if r := max(1200, v.rate*7/10); r != v.rate {
				v.rate = r
				v.enc.SetRate(r)
			}
		}
	} else if v.busy > 0 {
		v.busy--
	}
	if now.Sub(v.calm) > 8*time.Second && v.rate < v.top {
		v.calm, v.rate = now, min(v.top, v.rate*5/4)
		v.enc.SetRate(v.rate)
	}
}

// frame kodiert das ganze Bild; gezeigt wird davon nur der Bereich a.
func (v *videoOut) frame(pix []byte, stride int, a rect, now time.Time) []byte {
	w, h := v.w, v.h
	if len(v.nv) != w*h*3/2 {
		v.nv = make([]byte, w*h*3/2)
	}
	toNV12(v.nv, pix, stride, w, h)
	data, key, err := v.enc.Encode(v.nv, v.first)
	if err != nil {
		log.Printf("Video: %v", err)
		v.close()
		v.failed = true
		return nil
	}
	if len(data) == 0 {
		return nil
	}
	if v.first && !key {
		return nil
	}
	codec, hw, _ := v.enc.Info()
	flags := byte(0)
	if key {
		flags |= 1
	}
	if v.first {
		flags |= 2 // neuer Strom
	}
	if hw {
		flags |= 4
	}
	v.first, v.last = false, now
	var b bytes.Buffer
	rectHeader(&b, a, encVideo)
	var x [10]byte
	binary.BigEndian.PutUint32(x[0:], uint32(len(data)))
	x[4], x[5] = codec, flags
	binary.BigEndian.PutUint16(x[6:], uint16(w))
	binary.BigEndian.PutUint16(x[8:], uint16(h))
	b.Write(x[:])
	b.Write(data)
	return b.Bytes()
}

// toNV12 rechnet BGRX nach BT.709 (16–235) um, verteilt auf mehrere Kerne.
func toNV12(dst, src []byte, stride, w, h int) {
	n := min(max(1, runtime.NumCPU()-1), 8)
	step := (h/n + 2) &^ 1
	var wg sync.WaitGroup
	for y := 0; y < h; y += step {
		wg.Add(1)
		go func(y0, y1 int) {
			defer wg.Done()
			for y := y0; y < y1; y += 2 {
				a := src[y*stride*4 : y*stride*4+w*4]
				b := src[(y+1)*stride*4 : (y+1)*stride*4+w*4]
				ya, yb := dst[y*w:y*w+w], dst[(y+1)*w:(y+1)*w+w]
				uv := dst[w*h+y/2*w : w*h+y/2*w+w]
				for x := 0; x < w; x += 2 {
					i := x * 4
					p, q := a[i:i+8:i+8], b[i:i+8:i+8]
					b0, g0, r0 := int32(p[0]), int32(p[1]), int32(p[2])
					b1, g1, r1 := int32(p[4]), int32(p[5]), int32(p[6])
					b2, g2, r2 := int32(q[0]), int32(q[1]), int32(q[2])
					b3, g3, r3 := int32(q[4]), int32(q[5]), int32(q[6])
					ya[x] = byte((11966*r0 + 40254*g0 + 4064*b0 + 1081344) >> 16)
					ya[x+1] = byte((11966*r1 + 40254*g1 + 4064*b1 + 1081344) >> 16)
					yb[x] = byte((11966*r2 + 40254*g2 + 4064*b2 + 1081344) >> 16)
					yb[x+1] = byte((11966*r3 + 40254*g3 + 4064*b3 + 1081344) >> 16)
					r, g, bl := (r0+r1+r2+r3)>>2, (g0+g1+g2+g3)>>2, (b0+b1+b2+b3)>>2
					uv[x] = byte((-6596*r - 22189*g + 28784*bl + 8421376) >> 16)
					uv[x+1] = byte((28784*r - 26145*g - 2639*bl + 8421376) >> 16)
				}
			}
		}(y, min(y+step, h))
	}
	wg.Wait()
}

// isKeyPacket prüft, ob ein Paket mit Startcodes ein Schlüsselbild ist und seine Kopfdaten mitbringt.
func isKeyPacket(b []byte, codec byte) (key, head bool) {
	for i := 0; i+3 < len(b); i++ {
		if b[i] != 0 || b[i+1] != 0 || b[i+2] != 1 {
			continue
		}
		if codec == codecHEVC {
			t := b[i+3] >> 1 & 0x3f
			key = key || t >= 16 && t <= 21
			head = head || t == 33
		} else {
			t := b[i+3] & 0x1f
			key = key || t == 5
			head = head || t == 7
		}
		if key {
			return
		}
		i += 3
	}
	return
}
