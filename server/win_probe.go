//go:build windows && !mini

package main

// Messfenster für die Eingabe: klein, immer im Vordergrund, nimmt niemandem den Fokus weg. Der Klick geht
// den normalen Weg durch Windows, darum stimmt die gemessene Zeit mit der eines Programms überein.

import (
	"errors"
	"log"
	"net"
	"runtime"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pGetCursorPos = user32.NewProc("GetCursorPos")
	pSetCursorPos = user32.NewProc("SetCursorPos")
	pFillRect     = user32.NewProc("FillRect")
	pUpdateWindow = user32.NewProc("UpdateWindow")
	pFromPoint    = user32.NewProc("WindowFromPoint")
	pPostThread   = user32.NewProc("PostThreadMessageW")
	pClassName    = user32.NewProc("GetClassNameW")
	probeClass    = windows.StringToUTF16Ptr("RemoteLinkMessung")
	probeMu       sync.Mutex // nur eine Messung zugleich
	probeReg      bool
	probeWhite    bool
	probeHits     = make(chan float64, 8)
)

var probeProc = windows.NewCallback(func(h, msg, w, l uintptr) uintptr {
	switch msg {
	case 0x0F: // WM_PAINT
		var ps paintStruct
		dc, _, _ := pBeginPaint.Call(h, uintptr(unsafe.Pointer(&ps)))
		b := uintptr(4) // BLACK_BRUSH
		if probeWhite {
			b = 0
		}
		br, _, _ := pGetStockObject.Call(b)
		r := [4]int32{0, 0, 4096, 4096}
		pFillRect.Call(dc, uintptr(unsafe.Pointer(&r)), br)
		pEndPaint.Call(h, uintptr(unsafe.Pointer(&ps)))
		return 0
	case 0x21: // WM_MOUSEACTIVATE: Klick annehmen, Fokus lassen
		return 3
	case 0x201, 0x203: // linke Taste
		at := gameClock()
		probeWhite = !probeWhite
		pInvalidate.Call(h, 0, 0)
		pUpdateWindow.Call(h)
		select {
		case probeHits <- at:
		default:
		}
		return 0
	}
	r, _, _ := pDefWindowProc.Call(h, msg, w, l)
	return r
})

type winProbe struct {
	at   [2]int // Mitte des Messfensters
	q    chan func()
	tid  uint32
	quit chan struct{}
	done chan struct{}
}

func newProber(mon string) (prober, probeAt, error) {
	ms := listMonitors()
	if len(ms) == 0 {
		return nil, probeAt{}, errors.New("kein Monitor")
	}
	if !probeMu.TryLock() {
		return nil, probeAt{}, errors.New("Dort läuft schon eine Messung.")
	}
	m := pickArea(ms, mon)
	at := probeAt{40, 40, 96, m.W, m.H}
	p := &winProbe{[2]int{m.X + at.X + at.S/2, m.Y + at.Y + at.S/2}, make(chan func(), 1), 0, make(chan struct{}), make(chan struct{})}
	ready := make(chan error, 1)
	go func() {
		runtime.LockOSThread() // Thread wird am Ende verworfen
		defer probeMu.Unlock()
		defer close(p.done)
		var d desktopFollower
		d.follow(true)
		inst, _, _ := pPrivacyModule.Call(0)
		if !probeReg {
			c := wndClassEx{WndProc: probeProc, Instance: inst, ClassName: probeClass}
			c.Size = uint32(unsafe.Sizeof(c))
			if ok, _, e := pRegisterClassEx.Call(uintptr(unsafe.Pointer(&c))); ok == 0 {
				ready <- e
				return
			}
			probeReg = true
		}
		probeWhite = false
		// TOPMOST, TOOLWINDOW, NOACTIVATE; POPUP
		h, _, e := pCreateWindow.Call(0x8|0x80|0x8000000, uintptr(unsafe.Pointer(probeClass)), 0, 0x80000000, uintptr(m.X+at.X), uintptr(m.Y+at.Y), uintptr(at.S), uintptr(at.S), 0, 0, inst, 0)
		if h == 0 {
			ready <- e
			return
		}
		defer pDestroyWindow.Call(h)
		pSetWindowPos.Call(h, ^uintptr(0), 0, 0, 0, 0, 0x1|0x2|0x10|0x40)
		var old [2]int32
		pGetCursorPos.Call(uintptr(unsafe.Pointer(&old)))
		defer func() { pSetCursorPos.Call(uintptr(old[0]), uintptr(old[1])) }()
		p.tid = windows.GetCurrentThreadId()
		ready <- nil
		for {
			var msg [12]uintptr
			for {
				r, _, _ := pPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1)
				if r == 0 {
					break
				}
				pDispatch.Call(uintptr(unsafe.Pointer(&msg)))
			}
			select {
			case f := <-p.q:
				pSetWindowPos.Call(h, ^uintptr(0), 0, 0, 0, 0, 0x1|0x2|0x10|0x40)
				pSetCursorPos.Call(uintptr(m.X+at.X+at.S/2), uintptr(m.Y+at.Y+at.S/2))
				f()
			case <-p.quit:
				return
			default:
				pMsgWait.Call(0, 0, 0, 1, 0x4FF)
			}
		}
	}()
	if err := <-ready; err != nil {
		return nil, at, err
	}
	return p, at, nil
}

func (p *winProbe) hit() (float64, error) {
	for len(probeHits) > 0 {
		<-probeHits
	}
	down, up := uint32(2), uint32(4)
	if s, _, _ := pGetSystemMetrics.Call(23); s != 0 { // Tasten vertauscht
		down, up = 8, 16
	}
	select {
	case p.q <- func() { send(mouseEv(mouseIn{Flags: down}), mouseEv(mouseIn{Flags: up})) }:
		pPostThread.Call(uintptr(p.tid), 0x8001, 0, 0) // gleich aufwachen, sonst zählt das Warten mit
	case <-p.done:
		return 0, errors.New("Das Messfenster ist zu.")
	}
	select {
	case at := <-probeHits:
		return at, nil
	case <-time.After(700 * time.Millisecond):
		log.Printf("Messung: Klick nicht angekommen, davor liegt %q", windowAt(p.at[0], p.at[1]))
		return 0, errors.New("Der Klick kam dort nicht an. Liegt ein Vollbildspiel oder der Sperrbildschirm davor?")
	}
}
func (p *winProbe) close() { close(p.quit); <-p.done }

// windowAt nennt die Art des Fensters an einer Stelle, für das Protokoll
func windowAt(x, y int) string {
	h, _, _ := pFromPoint.Call(uintptr(uint64(uint32(x)) | uint64(uint32(y))<<32))
	var b [128]uint16
	pClassName.Call(h, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)))
	return windows.UTF16ToString(b[:])
}

// linkMbit ist die Geschwindigkeit der Netzwerkkarte, über die diese Verbindung läuft; 0 = unbekannt.
func linkMbit(c net.Conn) int {
	t, ok := c.LocalAddr().(*net.TCPAddr)
	if !ok {
		return 0
	}
	n := uint32(32 << 10)
	for try := 0; try < 4; try++ {
		b := make([]byte, n)
		a := (*windows.IpAdapterAddresses)(unsafe.Pointer(&b[0]))
		err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, 0xE, 0, a, &n) // ohne Anycast, Multicast, DNS
		if err == windows.ERROR_BUFFER_OVERFLOW {
			continue
		}
		if err != nil {
			return 0
		}
		for ; a != nil; a = a.Next {
			for u := a.FirstUnicastAddress; u != nil; u = u.Next {
				if ip := u.Address.IP(); ip != nil && ip.Equal(t.IP) {
					if s := a.TransmitLinkSpeed; s != ^uint64(0) && s < 1e15 {
						return int(s / 1e6)
					}
					return 0
				}
			}
		}
		return 0
	}
	return 0
}
