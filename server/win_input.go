//go:build windows

package main

import (
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pSendInput        = user32.NewProc("SendInput")
	pVkKeyScanEx      = user32.NewProc("VkKeyScanExW")
	pMapVirtualKeyEx  = user32.NewProc("MapVirtualKeyExW")
	pGetKeyboardLay   = user32.NewProc("GetKeyboardLayout")
	pGetForeground    = user32.NewProc("GetForegroundWindow")
	pGetWndThread     = user32.NewProc("GetWindowThreadProcessId")
	pGetKeyState      = user32.NewProc("GetKeyState")
	pPeekMessage      = user32.NewProc("PeekMessageW")
	pGetSystemMetrics = user32.NewProc("GetSystemMetrics")
)

type Input interface {
	Key(keysym uint32, down bool)
	Pointer(mask, x, y int)
	Scan(code uint16, down bool) // Taste nach ihrer Lage, ohne Umweg über Zeichen
	Wheel(x, y int)              // 120 = eine Raste; rechts und oben positiv
	Move(mask, dx, dy int)       // Maus um einen Abstand verschieben, für Spiele
	ReleaseAll()
}

// INPUT: mouseIn ist das größte Mitglied der Union und gibt Größe und Ausrichtung
// für 32 Bit (28 Byte) und 64 Bit (40 Byte) richtig vor.
type inputEv struct {
	Type uint32
	U    mouseIn
}
type mouseIn struct {
	Dx, Dy            int32
	Data, Flags, Time uint32
	Extra             uintptr
}
type keyIn struct {
	Vk, Scan    uint16
	Flags, Time uint32
	Extra       uintptr
}

type winInput struct {
	cap   Capturer
	q     chan func()
	desk  desktopFollower
	mask  int
	held  map[uint32]uint16 // Keysym -> VK (|0x100 = erweiterte Taste)
	ctrl  int
	shift int
	scans map[uint16]bool
}

func newInput(c Capturer) Input {
	in := &winInput{cap: c, q: make(chan func(), 256), held: map[uint32]uint16{}, scans: map[uint16]bool{}}
	go func() {
		runtime.LockOSThread()
		for f := range in.q {
			in.desk.follow(false)
			f()
		}
	}()
	return in
}

func send(ev ...inputEv) bool {
	if len(ev) == 0 {
		return true
	}
	n, _, _ := pSendInput.Call(uintptr(len(ev)), uintptr(unsafe.Pointer(&ev[0])), unsafe.Sizeof(ev[0]))
	return int(n) == len(ev)
}

func (in *winInput) send(ev ...inputEv) {
	if !send(ev...) && in.desk.follow(true) {
		send(ev...)
	}
}

func mouseEv(m mouseIn) inputEv {
	e := inputEv{Type: 0}
	e.U = m
	return e
}
func keyEv(k keyIn) inputEv {
	e := inputEv{Type: 1}
	*(*keyIn)(unsafe.Pointer(&e.U)) = k
	return e
}

func (in *winInput) Pointer(mask, x, y int) { in.q <- func() { in.pointer(mask, x, y) } }

func (in *winInput) pointer(mask, x, y int) {
	ox, oy := 0, 0
	if in.cap != nil {
		ox, oy = in.cap.Origin()
	}
	m := func(i uintptr) int { r, _, _ := pGetSystemMetrics.Call(i); return int(int32(r)) }
	vx, vy, vw, vh := m(76), m(77), m(78), m(79)
	if vw < 2 || vh < 2 {
		return
	}
	// Mitte des Bildpunkts treffen, damit nichts um 1 Pixel verrutscht
	ax := ((ox+x-vx)*65536 + 32768) / vw
	ay := ((oy+y-vy)*65536 + 32768) / vh
	in.buttons(mask, mouseEv(mouseIn{Dx: int32(ax), Dy: int32(ay), Flags: 0x0001 | 0x8000 | 0x4000}))
}

func (in *winInput) Move(mask, dx, dy int) {
	in.q <- func() { in.buttons(mask, mouseEv(mouseIn{Dx: int32(dx), Dy: int32(dy), Flags: 0x0001})) }
}

func (in *winInput) buttons(mask int, move inputEv) {
	evs := []inputEv{move}
	sw, _, _ := pGetSystemMetrics.Call(23)
	swap := sw != 0
	btn := func(bit int, down, up uint32) {
		if (mask^in.mask)&bit == 0 {
			return
		}
		f := up
		if mask&bit != 0 {
			f = down
		}
		evs = append(evs, mouseEv(mouseIn{Flags: f}))
	}
	if swap {
		btn(1, 0x8, 0x10)
		btn(4, 0x2, 0x4)
	} else {
		btn(1, 0x2, 0x4)
		btn(4, 0x8, 0x10)
	}
	btn(2, 0x20, 0x40)
	for i, bit := range []int{128, 256} { // Zurück und Vor
		if (mask^in.mask)&bit != 0 {
			f := uint32(0x100)
			if mask&bit != 0 {
				f = 0x80
			}
			evs = append(evs, mouseEv(mouseIn{Flags: f, Data: uint32(i + 1)}))
		}
	}
	wheel := func(bit int, flag uint32, d int32) {
		if mask&bit != 0 && in.mask&bit == 0 {
			evs = append(evs, mouseEv(mouseIn{Flags: flag, Data: uint32(d)}))
		}
	}
	wheel(8, 0x800, 120)
	wheel(16, 0x800, -120)
	wheel(32, 0x1000, -120)
	wheel(64, 0x1000, 120)
	in.mask = mask
	in.send(evs...)
}

// Scan drückt eine Taste nach ihrer Lage (Tastencode, 0xE0.. = erweitert). Welches Zeichen daraus wird,
// entscheidet wie bei einer angesteckten Tastatur das Layout dieses PCs, samt AltGr und toten Tasten.
func (in *winInput) Scan(code uint16, down bool) { in.q <- func() { in.scan(code, down) } }

func (in *winInput) scan(code uint16, down bool) {
	if !down && !in.scans[code] {
		return
	}
	k := keyIn{Scan: code & 0xff, Flags: 8}
	if code>>8 == 0xe0 {
		k.Flags |= 1
	}
	if code == 0xe11d { // Pause hat eine eigene Folge, dafür geht es nur über den Tastennamen
		k = keyIn{Vk: 0x13, Scan: 0x45}
	}
	if down {
		in.scans[code] = true
	} else {
		k.Flags |= 2
		delete(in.scans, code)
	}
	in.send(keyEv(k))
}

func (in *winInput) Wheel(x, y int) {
	in.q <- func() {
		if y != 0 {
			in.send(mouseEv(mouseIn{Flags: 0x800, Data: uint32(int32(y))}))
		}
		if x != 0 {
			in.send(mouseEv(mouseIn{Flags: 0x1000, Data: uint32(int32(x))}))
		}
	}
}

const ext = 0x100

var keymap = map[uint32]uint16{
	0xff08: 0x08, 0xff09: 0x09, 0xfe20: 0x09, 0xff0d: 0x0d, 0xff1b: 0x1b, 0xff13: 0x13, 0xff14: 0x91,
	0xff50: 0x24 | ext, 0xff51: 0x25 | ext, 0xff52: 0x26 | ext, 0xff53: 0x27 | ext, 0xff54: 0x28 | ext,
	0xff55: 0x21 | ext, 0xff56: 0x22 | ext, 0xff57: 0x23 | ext, 0xff63: 0x2d | ext, 0xffff: 0x2e | ext,
	0xff61: 0x2c | ext, 0xff67: 0x5d | ext, 0xff7f: 0x90 | ext,
	0xffe1: 0xa0, 0xffe2: 0xa1, 0xffe3: 0xa2, 0xffe4: 0xa3 | ext, 0xffe9: 0xa4, 0xffea: 0xa5 | ext,
	0xffe7: 0xa4, 0xffe8: 0xa5 | ext, 0xffeb: 0x5b | ext, 0xffec: 0x5c | ext,
	0xff8d: 0x0d | ext, 0xffaa: 0x6a, 0xffab: 0x6b, 0xffac: 0x6e, 0xffad: 0x6d, 0xffae: 0x6e, 0xffaf: 0x6f | ext,
	0xff95: 0x24, 0xff96: 0x25, 0xff97: 0x26, 0xff98: 0x27, 0xff99: 0x28, 0xff9a: 0x21, 0xff9b: 0x22, 0xff9c: 0x23, 0xff9d: 0x0c, 0xff9e: 0x2d, 0xff9f: 0x2e,
	0x1008ff11: 0xae | ext, 0x1008ff12: 0xad | ext, 0x1008ff13: 0xaf | ext, 0x1008ff14: 0xb3 | ext, 0x1008ff15: 0xb2 | ext,
	0x1008ff16: 0xb1 | ext, 0x1008ff17: 0xb0 | ext, 0x1008ff26: 0xa6 | ext, 0x1008ff27: 0xa7 | ext,
}

func init() {
	for i := uint32(0); i < 24; i++ {
		keymap[0xffbe+i] = uint16(0x70 + i)
	}
	for i := uint32(0); i < 10; i++ {
		keymap[0xffb0+i] = uint16(0x60 + i)
	}
}

func (in *winInput) layout() uintptr {
	w, _, _ := pGetForeground.Call()
	t, _, _ := pGetWndThread.Call(w, 0)
	l, _, _ := pGetKeyboardLay.Call(t)
	return l
}

func (in *winInput) vk(v uint16, down bool) {
	lay := in.layout()
	sc, _, _ := pMapVirtualKeyEx.Call(uintptr(v&0xff), 0, lay)
	k := keyIn{Vk: v & 0xff, Scan: uint16(sc)}
	if v&ext != 0 {
		k.Flags |= 1
	}
	if !down {
		k.Flags |= 2
	}
	in.send(keyEv(k))
}

func isMod(ks uint32) bool {
	return ks == 0xffe3 || ks == 0xffe4 || ks == 0xffe7 || ks == 0xffe8 || ks == 0xffe9 || ks == 0xffea || ks == 0xffeb || ks == 0xffec
}

func (in *winInput) Key(ks uint32, down bool) { in.q <- func() { in.key(ks, down) } }

func (in *winInput) key(ks uint32, down bool) {
	if !down {
		if v, ok := in.held[ks]; ok {
			delete(in.held, ks)
			in.vk(v, false)
			if isMod(ks) {
				in.ctrl--
			} else if ks == 0xffe1 || ks == 0xffe2 {
				in.shift--
			}
		}
		return
	}
	if v, ok := in.held[ks]; ok { // Tastenwiederholung
		if !isMod(ks) && ks != 0xffe1 && ks != 0xffe2 {
			in.vk(v, true)
		}
		return
	}
	if v, ok := keymap[ks]; ok {
		in.held[ks] = v
		if isMod(ks) {
			in.ctrl++
		} else if ks == 0xffe1 || ks == 0xffe2 {
			in.shift++
		}
		in.vk(v, true)
		return
	}
	// AltGr, Feststelltaste usw.: der Client schickt bereits das fertige Zeichen
	var r rune
	switch {
	case ks >= 0x20 && ks <= 0xff:
		r = rune(ks)
	case ks&0xff000000 == 0x01000000:
		r = rune(ks & 0xffffff)
	default:
		r = legacyKeysym(ks)
	}
	if r == 0 {
		return
	}
	if r < 0x10000 {
		s, _, _ := pVkKeyScanEx.Call(uintptr(r), in.layout())
		lo, hi := uint16(s)&0xff, uint16(s)>>8
		found := uint16(s) != 0xffff && lo != 0xff
		if in.ctrl > 0 {
			// Tastenkürzel: auch ohne exakte Umschalt-Übereinstimmung die Taste drücken
			if found {
				in.held[ks] = lo
				in.vk(lo, true)
			}
			return
		}
		if found && hi <= 1 && (hi == 1) == (in.shift > 0) && !capsOn() {
			// Tote Tasten (^ ´ `) dürfen nicht als Taste gesendet werden
			ch, _, _ := pMapVirtualKeyEx.Call(uintptr(lo), 2, in.layout())
			if ch&0x80000000 == 0 {
				in.held[ks] = lo
				in.vk(lo, true)
				return
			}
		}
	}
	var evs []inputEv
	for _, u := range windows.StringToUTF16(string(r)) {
		if u != 0 {
			evs = append(evs, keyEv(keyIn{Scan: u, Flags: 4}), keyEv(keyIn{Scan: u, Flags: 4 | 2}))
		}
	}
	in.send(evs...)
}

func capsOn() bool {
	var msg [48]byte
	pPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 0)
	s, _, _ := pGetKeyState.Call(0x14)
	return s&1 != 0
}

// Einige ältere Keysym-Nummern, die nicht direkt Unicode sind.
func legacyKeysym(ks uint32) rune {
	if r, ok := map[uint32]rune{0x20ac: '€', 0xad0: '‘', 0xad1: '’', 0xad2: '“', 0xad3: '”', 0xafe: '„', 0xafd: '‚',
		0xaaa: '–', 0xaa9: '—', 0xaae: '…', 0xae6: '•', 0xac9: '™', 0x13bc: 'Œ', 0x13bd: 'œ', 0x13be: 'Ÿ',
		0x1a9: 'Š', 0x1b9: 'š', 0x1ae: 'Ž', 0x1be: 'ž', 0x1c8: 'Č', 0x1e8: 'č', 0x1c6: 'Ć', 0x1e6: 'ć', 0x1d0: 'Đ', 0x1f0: 'đ'}[ks]; ok {
		return r
	}
	return 0
}

func (in *winInput) ReleaseAll() {
	in.q <- func() {
		for ks, v := range in.held {
			in.vk(v, false)
			delete(in.held, ks)
		}
		for c := range in.scans {
			in.scan(c, false)
		}
		if in.mask&(7|128|256) != 0 {
			var evs []inputEv
			for _, b := range []struct {
				bit int
				f   uint32
				d   uint32
			}{{1, 4, 0}, {4, 0x10, 0}, {2, 0x40, 0}, {128, 0x100, 1}, {256, 0x100, 2}} {
				if in.mask&b.bit != 0 {
					evs = append(evs, mouseEv(mouseIn{Flags: b.f, Data: b.d}))
				}
			}
			in.send(evs...)
			in.mask = 0
		}
	}
	close(in.q)
}
