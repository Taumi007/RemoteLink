package main

// RFB 3.8 (VNC) innerhalb des verschlüsselten Kanals, mit Tight-Kodierung.

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"log"
	"runtime"
	"sync"
	"time"
)

const (
	tile  = 64
	block = 256
)

type CursorImg struct {
	W, H, HotX, HotY int
	Pix              []byte // BGRX
	Mask             []byte // 1 Bit je Pixel, zeilenweise auf Bytes gerundet
}

// Capturer liefert das Bild eines Monitors als BGRX, zeilenweise ohne Lücken.
type Capturer interface {
	// Grab gibt Breite, Höhe und Pixel zurück. Der Puffer gehört dem Aufrufer nur bis zum nächsten Grab.
	Grab() (w, h int, pix []byte, err error)
	Cursor() (img *CursorImg, changed bool)
	Select(monitor string)
	Origin() (x, y int)
	Idle() (w, h int) // gerade kein Bild nötig; nur die Größe
	Close()
}

type rect struct{ x, y, w, h int }

type screenSession struct {
	c       *frameConn
	mu      sync.Mutex
	wake    chan struct{}
	want    bool
	full    bool
	quality int
	monitor string
	monSet  bool
	closed  bool
	cursor  bool
	flow    flow
	video   byte // Codecs, die der Betrachter für bewegte Bereiche annimmt; 0 = aus
	// Zeiger ist schon im Bild: Ein Fernseher ohne Maus zeigt sonst keinen an
	noCursor bool
}

func (s *screenSession) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func serveScreen(c *frameConn, monitor string, viewOnly, drawCursor bool) error {
	keepAwake(true)
	defer keepAwake(false)
	c.Write([]byte("RFB 003.008\n"))
	var v [12]byte
	if _, err := io.ReadFull(c.r, v[:]); err != nil {
		return err
	}
	c.Write([]byte{1, 1}) // nur "None": angemeldet wurde bereits
	if _, err := io.ReadFull(c.r, v[:1]); err != nil {
		return err
	}
	c.Write([]byte{0, 0, 0, 0})
	if _, err := io.ReadFull(c.r, v[:1]); err != nil {
		return err
	}
	cap := newCapturer(monitor, drawCursor)
	defer cap.Close()
	w, h, _, err := grabRetry(cap)
	if err != nil {
		return err
	}
	name := []byte("RemoteLink")
	b := make([]byte, 24, 24+len(name))
	binary.BigEndian.PutUint16(b[0:], uint16(w))
	binary.BigEndian.PutUint16(b[2:], uint16(h))
	copy(b[4:], []byte{32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0})
	binary.BigEndian.PutUint32(b[20:], uint32(len(name)))
	c.Write(append(b, name...))

	s := &screenSession{c: c, wake: make(chan struct{}, 1), quality: 6, noCursor: drawCursor}
	in := newInput(cap)
	defer in.ReleaseAll()
	errc := make(chan error, 1)
	go func() { errc <- s.reader(in, viewOnly) }()
	werr := s.writer(cap, w, h)
	c.Close()
	rerr := <-errc
	if werr != nil && !errors.Is(werr, errClosed) {
		return werr
	}
	return rerr
}

func grabRetry(cap Capturer) (w, h int, pix []byte, err error) {
	for i := 0; i < 50; i++ {
		if w, h, pix, err = cap.Grab(); err == nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	return
}

var errClosed = errors.New("beendet")

func (s *screenSession) reader(in Input, viewOnly bool) error {
	defer func() { s.mu.Lock(); s.closed = true; s.mu.Unlock(); s.poke() }()
	r := s.c.r
	var b [20]byte
	for {
		t, err := r.ReadByte()
		if err != nil {
			return err
		}
		switch t {
		case 0: // SetPixelFormat: noVNC verlangt genau unser Format (32 Bit)
			if _, err := io.ReadFull(r, b[:19]); err != nil {
				return err
			}
		case 2:
			if _, err := io.ReadFull(r, b[:3]); err != nil {
				return err
			}
			n := int(binary.BigEndian.Uint16(b[1:]))
			e := make([]byte, 4*n)
			if _, err := io.ReadFull(r, e); err != nil {
				return err
			}
			s.mu.Lock()
			for i := 0; i < n; i++ {
				v := int32(binary.BigEndian.Uint32(e[4*i:]))
				if v >= -32 && v <= -23 {
					s.quality = int(v) + 32
				}
				if v == -239 && !s.noCursor {
					s.cursor = true
				}
			}
			s.mu.Unlock()
		case 3:
			if _, err := io.ReadFull(r, b[:9]); err != nil {
				return err
			}
			s.mu.Lock()
			s.want = true
			s.flow.ack(time.Now())
			if b[0] == 0 {
				s.full = true
			}
			s.mu.Unlock()
			s.poke()
		case 4:
			if _, err := io.ReadFull(r, b[:7]); err != nil {
				return err
			}
			if !viewOnly {
				in.Key(binary.BigEndian.Uint32(b[3:]), b[0] != 0)
			}
			s.poke()
		case 5:
			if _, err := io.ReadFull(r, b[:5]); err != nil {
				return err
			}
			mask := int(b[0])
			if mask&0x80 != 0 { // Maus mit Zusatztasten: ein Byte mehr
				if _, err := io.ReadFull(r, b[5:6]); err != nil {
					return err
				}
				mask = mask&0x7f | int(b[5]&3)<<7
			}
			if !viewOnly {
				in.Pointer(mask, int(binary.BigEndian.Uint16(b[1:])), int(binary.BigEndian.Uint16(b[3:])))
			}
			s.poke()
		case 6:
			if _, err := io.ReadFull(r, b[:7]); err != nil {
				return err
			}
			n := int64(int32(binary.BigEndian.Uint32(b[3:])))
			if n < 0 {
				n = -n
			}
			if n > maxFrame {
				return errors.New("Zwischenablage zu groß")
			}
			if _, err := io.CopyN(io.Discard, r, n); err != nil {
				return err
			}
		case 251: // eigene Erweiterung: Taste nach ihrer Lage
			if _, err := io.ReadFull(r, b[:3]); err != nil {
				return err
			}
			if !viewOnly {
				in.Scan(binary.BigEndian.Uint16(b[1:]), b[0] != 0)
			}
			s.poke()
		case 252: // eigene Erweiterung: Rad mit feinen Schritten
			if _, err := io.ReadFull(r, b[:4]); err != nil {
				return err
			}
			if !viewOnly {
				in.Wheel(int(int16(binary.BigEndian.Uint16(b[0:]))), int(int16(binary.BigEndian.Uint16(b[2:]))))
			}
			s.poke()
		case 253: // eigene Erweiterung: Video für bewegte Bereiche (Codecs; 0 = aus, 128 = Bild ruht)
			if _, err := io.ReadFull(r, b[:1]); err != nil {
				return err
			}
			s.mu.Lock()
			s.video = b[0]
			s.mu.Unlock()
			s.poke()
		case 250: // eigene Erweiterung: Monitor wechseln
			if _, err := io.ReadFull(r, b[:1]); err != nil {
				return err
			}
			id := make([]byte, b[0])
			if _, err := io.ReadFull(r, id); err != nil {
				return err
			}
			s.mu.Lock()
			s.monitor, s.monSet = string(id), true
			s.mu.Unlock()
			s.poke()
		default:
			return errors.New("unbekannte RFB-Nachricht")
		}
	}
}

func (s *screenSession) writer(cap Capturer, w, h int) error {
	interval := 33 * time.Millisecond
	if mini { // alte PCs schonen
		interval = 80 * time.Millisecond
	}
	var prev []byte
	cw, ch := w, h
	var lossy []bool
	var lossyAt []time.Time
	var mo *motionMap
	var changed []bool
	vid := &videoOut{}
	defer vid.close()
	reset := func() {
		n := ((cw + tile - 1) / tile) * ((ch + tile - 1) / tile)
		prev, lossy, lossyAt = nil, make([]bool, n), make([]time.Time, n)
		mo, changed = newMotion(cw, ch), make([]bool, n)
	}
	reset()
	fails := 0
	cursorPending := true
	var curImg *CursorImg
	for {
		s.mu.Lock()
		want, full, q, closed, cursorOK := s.want, s.full, s.quality, s.closed, s.cursor
		pause := s.video&0x80 != 0
		if vid.mask != s.video&0x7f {
			vid.close()
			vid.mask, vid.failed = s.video&0x7f, false
		}
		if vid.enc != nil && mo.on && len(s.flow.sent) > 0 {
			// Video wartet nicht auf jede Bestätigung, sonst bestimmt die Laufzeit die Bildrate
			want = s.flow.room(time.Now())
			if !want {
				s.mu.Unlock()
				vid.congested(true, time.Now())
				select {
				case <-s.wake:
				case <-time.After(8 * time.Millisecond):
				}
				continue
			}
		}
		if s.monSet {
			cap.Select(s.monitor)
			s.monSet = false
		}
		s.mu.Unlock()
		if closed {
			return errClosed
		}
		if !want {
			<-s.wake
			continue
		}
		start := time.Now()
		if pause {
			// Das Bild kommt über den Spielekanal; hier nur noch Zeigerform und Auflösung
			gw, gh := cap.Idle()
			img, changed := cap.Cursor()
			if changed {
				curImg, cursorPending = img, true
			}
			if gw == cw && gh == ch {
				if prev = nil; cursorPending && cursorOK && curImg != nil {
					var out bytes.Buffer
					out.Write([]byte{0, 0, 0, 1})
					cursorRect(&out, curImg)
					cursorPending = false
					s.mu.Lock()
					s.want = false
					s.flow.out(time.Now())
					s.mu.Unlock()
					if err := s.send(out.Bytes()); err != nil {
						return err
					}
				} else {
					wait(s.wake, 30*time.Millisecond)
				}
				continue
			}
		}
		gw, gh, pix, err := cap.Grab()
		if err != nil {
			// z.B. Sperrbildschirm oder Auflösungswechsel: letztes Bild stehen lassen
			if fails++; fails%50 == 1 {
				log.Printf("Bildaufnahme: %v", err)
			}
			time.Sleep(100 * time.Millisecond)
			continue
		}
		fails = 0
		if gw != cw || gh != ch {
			cw, ch = gw, gh
			reset()
			b := []byte{0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x21} // -223 DesktopSize
			binary.BigEndian.PutUint16(b[8:], uint16(cw))
			binary.BigEndian.PutUint16(b[10:], uint16(ch))
			s.mu.Lock()
			s.want = false
			s.flow.out(time.Now())
			s.mu.Unlock()
			if err := s.send(b); err != nil {
				return err
			}
			continue
		}
		if full {
			prev = nil
		}
		if img, changed := cap.Cursor(); changed {
			curImg, cursorPending = img, true
		}
		area, moving := rect{}, false
		if vid.mask != 0 && prev != nil {
			markChanged(changed, prev, pix, cw, ch)
			mo.add(changed, cw, ch, start)
			if mo.on {
				area, moving = mo.area, vid.want(cw&^1, ch&^1, q)
			} else if vid.enc != nil && time.Since(vid.last) > videoLinger {
				vid.close()
			}
		}
		// Im bewegten Bereich übernimmt das Video, die Kacheln kümmern sich um den Rest
		var frame []byte
		touched := false
		rects, sharp := s.diff(prev, pix, cw, ch, lossy, lossyAt, func(tx, ty int) bool {
			if moving && area.hasTile(tx, ty) {
				touched = touched || changed[ty*mo.tw+tx]
				return true
			}
			return false
		})
		if moving && touched {
			vid.congested(false, start)
			if frame = vid.frame(pix, cw, area, start); frame != nil {
				for ty := area.y / tile; ty*tile < area.y+area.h; ty++ {
					for tx := area.x / tile; tx*tile < area.x+area.w; tx++ {
						lossy[ty*mo.tw+tx], lossyAt[ty*mo.tw+tx] = true, start
					}
				}
			}
			if frame == nil { // Encoder braucht noch ein Bild
				copyArea(prev, pix, cw, area)
				for ty := area.y / tile; ty*tile < area.y+area.h; ty++ {
					for tx := area.x / tile; tx*tile < area.x+area.w; tx++ {
						lossy[ty*mo.tw+tx], lossyAt[ty*mo.tw+tx] = true, start
					}
				}
			}
		}
		sendCur := cursorPending && cursorOK && curImg != nil
		if len(rects)+len(sharp) == 0 && !sendCur && frame == nil {
			if mo.on {
				wait(s.wake, 8*time.Millisecond)
			} else {
				wait(s.wake, interval)
			}
			continue
		}
		bufs, wasLossy := encodeAll(pix, cw, rects, false, q)
		if len(sharp) > 0 {
			b, l := encodeAll(pix, cw, sharp, true, q)
			rects, bufs, wasLossy = append(rects, sharp...), append(bufs, b...), append(wasLossy, l...)
		}
		now := time.Now()
		for i, r := range rects {
			for ty := r.y / tile; ty*tile < r.y+r.h; ty++ {
				for tx := r.x / tile; tx*tile < r.x+r.w; tx++ {
					k := ty*((cw+tile-1)/tile) + tx
					lossy[k], lossyAt[k] = wasLossy[i], now
				}
			}
		}
		if prev == nil {
			prev = make([]byte, len(pix))
		}
		copy(prev, pix)
		n := len(rects)
		var out bytes.Buffer
		if sendCur {
			n++
		}
		if frame != nil {
			n++
		}
		out.Write([]byte{0, 0, byte(n >> 8), byte(n)})
		if sendCur {
			cursorRect(&out, curImg)
			cursorPending = false
		}
		out.Write(frame)
		for i, r := range rects {
			rectHeader(&out, r, 7)
			out.Write(bufs[i])
		}
		s.mu.Lock()
		s.want = false
		s.flow.out(time.Now())
		if full {
			s.full = false
		}
		s.mu.Unlock()
		if err := s.send(out.Bytes()); err != nil {
			return err
		}
		pace := interval
		if frame != nil && vid.fast() {
			pace = 16 * time.Millisecond
		}
		if d := pace - time.Since(start); d > 0 {
			time.Sleep(d)
		}
	}
}

func wait(ch chan struct{}, d time.Duration) {
	// Eingaben wecken uns früher; kurz warten, damit das Ziel reagieren konnte.
	select {
	case <-ch:
		time.Sleep(8 * time.Millisecond)
	case <-time.After(d):
	}
}

func (s *screenSession) send(b []byte) error {
	s.c.SetWriteDeadline(time.Now().Add(60 * time.Second))
	_, err := s.c.Write(b)
	return err
}

func cursorRect(o *bytes.Buffer, c *CursorImg) {
	rectHeader(o, rect{c.HotX, c.HotY, c.W, c.H}, -239)
	o.Write(c.Pix)
	o.Write(c.Mask)
}

func rectHeader(o *bytes.Buffer, r rect, enc int32) {
	var b [12]byte
	binary.BigEndian.PutUint16(b[0:], uint16(r.x))
	binary.BigEndian.PutUint16(b[2:], uint16(r.y))
	binary.BigEndian.PutUint16(b[4:], uint16(r.w))
	binary.BigEndian.PutUint16(b[6:], uint16(r.h))
	binary.BigEndian.PutUint32(b[8:], uint32(enc))
	o.Write(b[:])
}

// diff sucht geänderte Bereiche. Ändert sich nichts, werden zuvor verlustbehaftet
// gesendete Bereiche nach und nach gestochen scharf nachgeliefert (exact=true).
func (s *screenSession) diff(prev, pix []byte, w, h int, lossy []bool, at []time.Time, skip func(tx, ty int) bool) (changed, sharpen []rect) {
	tw := (w + tile - 1) / tile
	collect := func(dirty func(tx, ty int) bool, max int) []rect {
		var out []rect
		for by := 0; by < h; by += block {
			for bx := 0; bx < w; bx += block {
				x0, y0, x1, y1 := 1<<30, 1<<30, 0, 0
				for ty := by / tile; ty < (by+block)/tile && ty*tile < h; ty++ {
					for tx := bx / tile; tx < (bx+block)/tile && tx*tile < w; tx++ {
						if dirty(tx, ty) {
							x0, y0 = min(x0, tx*tile), min(y0, ty*tile)
							x1, y1 = max2(x1, min(w, (tx+1)*tile)), max2(y1, min(h, (ty+1)*tile))
						}
					}
				}
				if x1 > 0 {
					out = append(out, rect{x0, y0, x1 - x0, y1 - y0})
					if len(out) == max {
						return out
					}
				}
			}
		}
		return out
	}
	r := collect(func(tx, ty int) bool {
		if skip(tx, ty) {
			return false
		}
		if prev == nil {
			return true
		}
		x, n := tx*tile*4, (min(w, (tx+1)*tile)-tx*tile)*4
		for y := ty * tile; y < min(h, (ty+1)*tile); y++ {
			o := y*w*4 + x
			if !bytes.Equal(prev[o:o+n], pix[o:o+n]) {
				return true
			}
		}
		return false
	}, 1<<30)
	if len(r) > 6 {
		return r, nil
	}
	// Wenig los: nebenbei verlustbehaftete Kacheln, die seit einer Weile stehen, scharf nachreichen
	now := time.Now()
	return r, collect(func(tx, ty int) bool {
		k := ty*tw + tx
		return !skip(tx, ty) && lossy[k] && now.Sub(at[k]) > 500*time.Millisecond
	}, 2)
}

func max2(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func encodeAll(pix []byte, stride int, rs []rect, exact bool, q int) ([][]byte, []bool) {
	out, lossy := make([][]byte, len(rs)), make([]bool, len(rs))
	n := min(runtime.NumCPU(), len(rs))
	var wg sync.WaitGroup
	next := make(chan int, len(rs))
	for i := range rs {
		next <- i
	}
	close(next)
	for k := 0; k < n; k++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range next {
				out[i], lossy[i] = encodeTight(pix, stride, rs[i], exact, q)
			}
		}()
	}
	wg.Wait()
	return out, lossy
}

var jpegQ = [10]int{25, 35, 45, 55, 65, 72, 80, 86, 91, 95}

func encodeTight(pix []byte, stride int, r rect, exact bool, q int) ([]byte, bool) {
	// Farben zählen (offene Hashtabelle)
	var keys [1024]uint32
	var used [1024]bool
	var idx [1024]uint8
	var pal []uint32
	index := make([]byte, 0, r.w*r.h)
	many := false
	var lastC uint32
	var lastI uint8
	have := false
scan:
	for y := r.y; y < r.y+r.h; y++ {
		o := (y*stride + r.x) * 4
		for x := 0; x < r.w; x++ {
			c := binary.LittleEndian.Uint32(pix[o+4*x:]) & 0xffffff
			if have && c == lastC {
				index = append(index, lastI)
				continue
			}
			k := (c * 2654435761) >> 22
			for used[k] && keys[k] != c {
				k = (k + 1) & 1023
			}
			if !used[k] {
				if len(pal) == 256 {
					many = true
					break scan
				}
				used[k], keys[k], idx[k] = true, c, uint8(len(pal))
				pal = append(pal, c)
			}
			lastC, lastI, have = c, idx[k], true
			index = append(index, lastI)
		}
	}
	rgb := func(b []byte, c uint32) []byte { return append(b, byte(c>>16), byte(c>>8), byte(c)) }
	if !many {
		if len(pal) == 1 {
			return rgb([]byte{0x80}, pal[0]), false
		}
		head := []byte{0x41, 1, byte(len(pal) - 1)} // Stream 0 neu starten, Palettenfilter
		for _, c := range pal {
			head = rgb(head, c)
		}
		data := index
		if len(pal) == 2 {
			row := (r.w + 7) / 8
			data = make([]byte, row*r.h)
			for i, v := range index {
				if v != 0 {
					x := i % r.w
					data[(i/r.w)*row+x/8] |= 0x80 >> (x & 7)
				}
			}
		}
		if len(data) < 12 {
			return append(head, data...), false
		}
		return appendData(head, deflate(data)), false
	}
	if exact || r.w*r.h < 64 {
		data := make([]byte, 0, r.w*r.h*3)
		for y := r.y; y < r.y+r.h; y++ {
			o := (y*stride + r.x) * 4
			for x := 0; x < r.w; x++ {
				p := pix[o+4*x : o+4*x+4]
				data = append(data, p[2], p[1], p[0])
			}
		}
		return appendData([]byte{0x01}, deflate(data)), false
	}
	img := image.NewRGBA(image.Rect(0, 0, r.w, r.h))
	for y := 0; y < r.h; y++ {
		o := ((y+r.y)*stride + r.x) * 4
		d := img.Pix[y*img.Stride:]
		for x := 0; x < r.w*4; x += 4 {
			d[x], d[x+1], d[x+2], d[x+3] = pix[o+x+2], pix[o+x+1], pix[o+x], 255
		}
	}
	var b bytes.Buffer
	jpeg.Encode(&b, img, &jpeg.Options{Quality: jpegQ[min(max2(q, 0), 9)]})
	return appendData([]byte{0x90}, b.Bytes()), true
}

var zpool = sync.Pool{New: func() any { w, _ := zlib.NewWriterLevel(io.Discard, zlib.BestSpeed); return w }}

func deflate(d []byte) []byte {
	var b bytes.Buffer
	w := zpool.Get().(*zlib.Writer)
	w.Reset(&b)
	w.Write(d)
	w.Close()
	zpool.Put(w)
	return b.Bytes()
}

func appendData(h, d []byte) []byte {
	n := len(d)
	h = append(h, byte(n&0x7f))
	if n > 0x7f {
		h[len(h)-1] |= 0x80
		h = append(h, byte(n>>7&0x7f))
		if n > 0x3fff {
			h[len(h)-1] |= 0x80
			h = append(h, byte(n>>14))
		}
	}
	return append(h, d...)
}

// markChanged vergleicht zwei Bilder kachelweise, auf mehrere Kerne verteilt.
func markChanged(out []bool, a, b []byte, w, h int) {
	tw := (w + tile - 1) / tile
	var wg sync.WaitGroup
	for ty := 0; ty*tile < h; ty++ {
		wg.Add(1)
		go func(ty int) {
			defer wg.Done()
			for tx := 0; tx < tw; tx++ {
				o0, n, c := tx*tile*4, (min(w, (tx+1)*tile)-tx*tile)*4, false
				for y := ty * tile; y < min(h, (ty+1)*tile) && !c; y++ {
					o := y*w*4 + o0
					c = !bytes.Equal(a[o:o+n], b[o:o+n])
				}
				out[ty*tw+tx] = c
			}
		}(ty)
	}
	wg.Wait()
}

func copyArea(dst, src []byte, stride int, a rect) {
	for y := a.y; y < a.y+a.h; y++ {
		o := (y*stride + a.x) * 4
		copy(dst[o:o+a.w*4], src[o:o+a.w*4])
	}
}
