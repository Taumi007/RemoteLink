//go:build windows

package main

import (
	"bytes"
	"errors"
	"runtime"
	"sort"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")
	advapi32 = windows.NewLazySystemDLL("advapi32.dll")

	pEnumDisplayMonitors = user32.NewProc("EnumDisplayMonitors")
	pGetMonitorInfo      = user32.NewProc("GetMonitorInfoW")
	pGetDC               = user32.NewProc("GetDC")
	pReleaseDC           = user32.NewProc("ReleaseDC")
	pSetDpiCtx           = user32.NewProc("SetProcessDpiAwarenessContext")
	pOpenInputDesktop    = user32.NewProc("OpenInputDesktop")
	pSetThreadDesktop    = user32.NewProc("SetThreadDesktop")
	pCloseDesktop        = user32.NewProc("CloseDesktop")
	pGetUserObjectInfo   = user32.NewProc("GetUserObjectInformationW")
	pGetCursorInfo       = user32.NewProc("GetCursorInfo")
	pGetIconInfo         = user32.NewProc("GetIconInfo")
	pLoadCursorW         = user32.NewProc("LoadCursorW")
	pDrawIconEx          = user32.NewProc("DrawIconEx")
	pCreateCompatibleDC  = gdi32.NewProc("CreateCompatibleDC")
	pCreateDIBSection    = gdi32.NewProc("CreateDIBSection")
	pSelectObject        = gdi32.NewProc("SelectObject")
	pDeleteObject        = gdi32.NewProc("DeleteObject")
	pDeleteDC            = gdi32.NewProc("DeleteDC")
	pBitBlt              = gdi32.NewProc("BitBlt")
	pGetObject           = gdi32.NewProc("GetObjectW")
	pGdiFlush            = gdi32.NewProc("GdiFlush")
	pSetExecState        = kernel32.NewProc("SetThreadExecutionState")
	pSetDpiAware         = user32.NewProc("SetProcessDPIAware")
	pDwmEnabled          = windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmIsCompositionEnabled")
)

type winRect struct{ L, T, R, B int32 }
type monitorInfoEx struct {
	Size          uint32
	Monitor, Work winRect
	Flags         uint32
	Device        [32]uint16
}

var (
	monMu  sync.Mutex
	monAcc []Monitor
	monCB  = windows.NewCallback(func(h, dc, r, p uintptr) uintptr {
		var mi monitorInfoEx
		mi.Size = uint32(unsafe.Sizeof(mi))
		if ok, _, _ := pGetMonitorInfo.Call(h, uintptr(unsafe.Pointer(&mi))); ok != 0 {
			m := mi.Monitor
			monAcc = append(monAcc, Monitor{ID: windows.UTF16ToString(mi.Device[:]), X: int(m.L), Y: int(m.T),
				W: int(m.R - m.L), H: int(m.B - m.T), Primary: mi.Flags&1 != 0})
		}
		return 1
	})
)

func listMonitors() []Monitor {
	monMu.Lock()
	defer monMu.Unlock()
	monAcc = nil
	pEnumDisplayMonitors.Call(0, 0, monCB, 0)
	out := append([]Monitor{}, monAcc...)
	sort.Slice(out, func(i, j int) bool {
		if out[i].X != out[j].X {
			return out[i].X < out[j].X
		}
		return out[i].Y < out[j].Y
	})
	return out
}

// desktopFollower hält den aktuellen Thread auf dem gerade sichtbaren Desktop
// (normal, UAC-Abfrage oder Sperrbildschirm).
type desktopFollower struct {
	h    uintptr
	name string
	last time.Time
}

func (d *desktopFollower) follow(force bool) (changed bool) {
	if !force && time.Since(d.last) < 200*time.Millisecond {
		return false
	}
	d.last = time.Now()
	h, _, _ := pOpenInputDesktop.Call(0, 0, 0x10000000) // GENERIC_ALL
	if h == 0 {
		return false
	}
	var buf [128]uint16
	var n uint32
	pGetUserObjectInfo.Call(h, 2, uintptr(unsafe.Pointer(&buf)), unsafe.Sizeof(buf), uintptr(unsafe.Pointer(&n)))
	name := windows.UTF16ToString(buf[:])
	if name == d.name && d.h != 0 {
		pCloseDesktop.Call(h)
		return false
	}
	if ok, _, _ := pSetThreadDesktop.Call(h); ok == 0 {
		pCloseDesktop.Call(h)
		return false
	}
	if d.h != 0 {
		pCloseDesktop.Call(d.h)
	}
	d.h, d.name = h, name
	return true
}

type dib struct {
	dc, bmp, old uintptr
	w, h         int
	pix          []byte
}

type bitmapInfo struct {
	Size                   uint32
	W, H                   int32
	Planes, Bits           uint16
	Compression, ImageSize uint32
	Xp, Yp                 int32
	Used, Important        uint32
	_                      uint32
}

func newDIB(w, h int) (*dib, error) {
	if w <= 0 || h <= 0 {
		return nil, errors.New("leeres Bild")
	}
	dc, _, _ := pCreateCompatibleDC.Call(0)
	bi := bitmapInfo{Size: 40, W: int32(w), H: -int32(h), Planes: 1, Bits: 32}
	var bits unsafe.Pointer
	bmp, _, err := pCreateDIBSection.Call(dc, uintptr(unsafe.Pointer(&bi)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if bmp == 0 || bits == nil {
		pDeleteDC.Call(dc)
		return nil, err
	}
	old, _, _ := pSelectObject.Call(dc, bmp)
	return &dib{dc, bmp, old, w, h, unsafe.Slice((*byte)(bits), w*h*4)}, nil
}

func (d *dib) free() {
	if d == nil {
		return
	}
	pSelectObject.Call(d.dc, d.old)
	pDeleteObject.Call(d.bmp)
	pDeleteDC.Call(d.dc)
}

type winCapturer struct {
	mu     sync.Mutex
	mon    string
	area   Monitor
	areaAt time.Time
	desk   desktopFollower
	d      *dib
	dup    duplicator
	req    chan func()
	stop   chan struct{}
	curH   uintptr
	curImg *CursorImg
	curSet bool
	hidden bool
	draw   bool // Mauszeiger ins Bild zeichnen
}

// Alle GDI-Aufrufe laufen auf einem eigenen, festen Thread.
func newCapturer(m string, drawCursor bool) Capturer {
	c := &winCapturer{mon: m, draw: drawCursor, req: make(chan func()), stop: make(chan struct{})}
	go func() {
		runtime.LockOSThread() // Thread wird am Ende verworfen
		for {
			select {
			case f := <-c.req:
				f()
			case <-c.stop:
				c.dup.close()
				c.d.free()
				return
			}
		}
	}()
	return c
}

func (c *winCapturer) do(f func()) {
	done := make(chan struct{})
	c.req <- func() { defer close(done); f() }
	<-done
}

func (c *winCapturer) Close() { close(c.stop) }

// Idle gibt die Aufnahme frei, solange der Spielemodus sie braucht: Windows erlaubt je Programm nur eine.
func (c *winCapturer) Idle() (w, h int) {
	c.do(func() {
		c.dup.close()
		a := c.refreshArea()
		w, h = a.W, a.H
	})
	return
}

func (c *winCapturer) Select(m string) {
	c.mu.Lock()
	c.mon, c.areaAt = m, time.Time{}
	c.mu.Unlock()
}

func (c *winCapturer) Origin() (int, int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.area.X, c.area.Y
}

func (c *winCapturer) refreshArea() Monitor {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.areaAt) < 500*time.Millisecond {
		return c.area
	}
	ms := listMonitors()
	if len(ms) == 0 {
		return c.area
	}
	c.areaAt = time.Now()
	c.area = pickArea(ms, c.mon)
	return c.area
}

func pickArea(ms []Monitor, id string) Monitor {
	if id == "*" {
		a := ms[0]
		x1, y1 := a.X+a.W, a.Y+a.H
		for _, m := range ms[1:] {
			a.X, a.Y = min(a.X, m.X), min(a.Y, m.Y)
			x1, y1 = max(x1, m.X+m.W), max(y1, m.Y+m.H)
		}
		a.W, a.H = x1-a.X, y1-a.Y
		return a
	}
	sel := ms[0]
	for _, m := range ms {
		if m.Primary {
			sel = m
		}
	}
	for _, m := range ms {
		if m.ID == id {
			sel = m
		}
	}
	return sel
}

func (c *winCapturer) Grab() (w, h int, pix []byte, err error) {
	c.do(func() {
		if c.desk.follow(false) {
			c.curH = 0
			c.dup.close()
			c.mu.Lock()
			c.areaAt = time.Time{}
			c.mu.Unlock()
		}
		a := c.refreshArea()
		if c.d == nil || c.d.w != a.W || c.d.h != a.H {
			c.d.free()
			if c.d, err = newDIB(a.W, a.H); err != nil {
				return
			}
		}
		c.mu.Lock()
		one := c.mon != "*"
		c.mu.Unlock()
		if !c.draw && one && c.dup.grab(a, c.d.pix) {
			w, h, pix = a.W, a.H, c.d.pix
			return
		}
		dc, _, e := pGetDC.Call(0)
		if dc == 0 {
			err = e
			return
		}
		defer pReleaseDC.Call(0, dc)
		// SRCCOPY|CAPTUREBLT: auch halbtransparente Fenster
		rop := uintptr(0x00CC0020 | 0x40000000)
		if mini && composited() {
			rop = 0x00CC0020 // Aero liefert sie ohnehin; CAPTUREBLT ließe dort den Mauszeiger flackern
		}
		ok, _, e := pBitBlt.Call(c.d.dc, 0, 0, uintptr(a.W), uintptr(a.H), dc, uintptr(a.X), uintptr(a.Y), rop)
		if ok == 0 {
			c.desk.last = time.Time{}
			err = e
			return
		}
		if c.draw {
			drawCursorOn(c.d.dc, a)
		}
		pGdiFlush.Call()
		w, h, pix = a.W, a.H, c.d.pix
	})
	return
}

func composited() bool {
	var on int32
	if pDwmEnabled.Find() != nil {
		return false
	}
	r, _, _ := pDwmEnabled.Call(uintptr(unsafe.Pointer(&on)))
	return r == 0 && on != 0
}

type cursorInfo struct {
	Size, Flags uint32
	Cursor      uintptr
	X, Y        int32
}
type iconInfo struct {
	Icon        int32
	HotX, HotY  uint32
	Mask, Color uintptr
}
type bitmapHdr struct {
	Type, W, H, WBytes int32
	Planes, Bits       uint16
	Ptr                uintptr
}

func drawCursorOn(dc uintptr, a Monitor) {
	ci := cursorInfo{}
	ci.Size = uint32(unsafe.Sizeof(ci))
	if ok, _, _ := pGetCursorInfo.Call(uintptr(unsafe.Pointer(&ci))); ok == 0 || ci.Flags&1 == 0 || ci.Cursor == 0 {
		return
	}
	var ii iconInfo
	h := ci.Cursor
	if ok, _, _ := pGetIconInfo.Call(h, uintptr(unsafe.Pointer(&ii))); ok != 0 {
		if ii.Color != 0 {
			pDeleteObject.Call(ii.Color)
		}
		pDeleteObject.Call(ii.Mask)
	} else if h, _, _ = pLoadCursorW.Call(0, 32512); h == 0 { // Zeiger nicht lesbar: normaler Pfeil
		return
	}
	pDrawIconEx.Call(dc, uintptr(int(ci.X)-a.X-int(ii.HotX)), uintptr(int(ci.Y)-a.Y-int(ii.HotY)), h, 0, 0, 0, 0, 3)
}

func (c *winCapturer) Cursor() (img *CursorImg, changed bool) {
	c.do(func() {
		ci := cursorInfo{}
		ci.Size = uint32(unsafe.Sizeof(ci))
		if ok, _, _ := pGetCursorInfo.Call(uintptr(unsafe.Pointer(&ci))); ok == 0 {
			return
		}
		if ci.Cursor == c.curH && c.curSet {
			return
		}
		if ci.Flags&1 == 0 || ci.Cursor == 0 {
			// Unsichtbar (z.B. während des Tippens): letzten Zeiger behalten
			return
		}
		n := renderCursor(ci.Cursor)
		if n == nil {
			return
		}
		c.curH, c.curSet = ci.Cursor, true
		if c.curImg != nil && bytes.Equal(c.curImg.Pix, n.Pix) && bytes.Equal(c.curImg.Mask, n.Mask) && c.curImg.HotX == n.HotX && c.curImg.HotY == n.HotY {
			return
		}
		c.curImg, img, changed = n, n, true
	})
	return
}

func renderCursor(h uintptr) *CursorImg {
	var ii iconInfo
	if ok, _, _ := pGetIconInfo.Call(h, uintptr(unsafe.Pointer(&ii))); ok == 0 {
		return nil
	}
	var bm bitmapHdr
	src := ii.Color
	if src == 0 {
		src = ii.Mask
	}
	pGetObject.Call(src, unsafe.Sizeof(bm), uintptr(unsafe.Pointer(&bm)))
	if ii.Color != 0 {
		pDeleteObject.Call(ii.Color)
	}
	pDeleteObject.Call(ii.Mask)
	w, ht := int(bm.W), int(bm.H)
	if ii.Color == 0 {
		ht /= 2
	}
	if w <= 0 || ht <= 0 || w > 256 || ht > 256 {
		return nil
	}
	// Einmal auf Schwarz, einmal auf Weiß zeichnen; aus dem Unterschied folgt die Deckkraft.
	draw := func(bg byte) []byte {
		d, err := newDIB(w, ht)
		if err != nil {
			return nil
		}
		defer d.free()
		for i := range d.pix {
			d.pix[i] = bg
		}
		pDrawIconEx.Call(d.dc, 0, 0, h, uintptr(w), uintptr(ht), 0, 0, 3)
		pGdiFlush.Call()
		return append([]byte{}, d.pix...)
	}
	b, wh := draw(0), draw(255)
	if b == nil || wh == nil {
		return nil
	}
	row := (w + 7) / 8
	out := &CursorImg{W: w, H: ht, HotX: min(int(ii.HotX), w-1), HotY: min(int(ii.HotY), ht-1), Pix: make([]byte, w*ht*4), Mask: make([]byte, row*ht)}
	set := func(x, y int, v byte) {
		o := (y*w + x) * 4
		out.Pix[o], out.Pix[o+1], out.Pix[o+2] = v, v, v
		out.Mask[y*row+x/8] |= 0x80 >> (x & 7)
	}
	inv := make([]bool, w*ht)
	for i := 0; i < w*ht; i++ {
		o := i * 4
		diff := int(wh[o+1]) - int(b[o+1])
		if diff < -64 { // invertierender Bildpunkt (Textzeiger)
			inv[i] = true
			continue
		}
		if alpha := 255 - diff; alpha >= 128 {
			for k := 0; k < 3; k++ {
				out.Pix[o+k] = byte(min(255, int(b[o+k])*255/min(alpha, 255)))
			}
			out.Mask[(i/w)*row+(i%w)/8] |= 0x80 >> (i % w & 7)
		}
	}
	// Invertierende Zeiger gibt es im Protokoll nicht: schwarz mit weißem Rand.
	for i, v := range inv {
		if !v {
			continue
		}
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				x, y := i%w+dx, i/w+dy
				if x >= 0 && y >= 0 && x < w && y < ht && !inv[y*w+x] {
					set(x, y, 255)
				}
			}
		}
	}
	for i, v := range inv {
		if v {
			set(i%w, i/w, 0)
		}
	}
	return out
}

var awake struct {
	mu   sync.Mutex
	n    int
	ch   chan bool
	once sync.Once
}

// keepAwake verhindert Bildschirm-Aus und Standby, solange jemand verbunden ist.
func keepAwake(on bool) {
	awake.once.Do(func() {
		awake.ch = make(chan bool, 16)
		go func() {
			runtime.LockOSThread()
			for v := range awake.ch {
				f := uintptr(0x80000000)
				if v {
					f |= 3
				}
				pSetExecState.Call(f)
			}
		}()
	})
	awake.mu.Lock()
	defer awake.mu.Unlock()
	if on {
		if awake.n++; awake.n == 1 {
			awake.ch <- true
		}
	} else if awake.n--; awake.n == 0 {
		awake.ch <- false
	}
}
