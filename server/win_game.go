//go:build windows && !mini

package main

// Spielemodus über die Grafikkarte: Aufnahme, Umrechnen, Skalieren und Kodieren bleiben dort (NVENC, AMF,
// Quick Sync über Media Foundation). Der Prozessor sieht nur das fertige Paket.

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	iidVideoDevice  = guid("10EC4D5B-975A-4689-B9E4-D0AAC30FE333")
	iidVideoContext = guid("61F21C45-3C0E-4A74-9CEA-67100D9AD5E4")
	iidMultithread  = guid("9B7E4E00-342C-4106-A19F-4F2704F689F0")
	iidDXGIDevice   = guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C")
	mftD3DAware     = guid("206B4FC8-FCF9-4C51-AFE3-9764369E33A0")
	apiBuffer       = guid("0DB96574-B6A4-4C8B-8106-3773DE0310CD")

	pMFCreateManager    = mfplat.NewProc("MFCreateDXGIDeviceManager")
	pMFCreateSurfaceBuf = mfplat.NewProc("MFCreateDXGISurfaceBuffer")
	pEnumDisplaySet     = user32.NewProc("EnumDisplaySettingsW")
	pQPC                = kernel32.NewProc("QueryPerformanceCounter")
	pQPF                = kernel32.NewProc("QueryPerformanceFrequency")
	pBeginPeriod        = windows.NewLazySystemDLL("winmm.dll").NewProc("timeBeginPeriod")
	pEndPeriod          = windows.NewLazySystemDLL("winmm.dll").NewProc("timeEndPeriod")
	pGPUPriority        = gdi32.NewProc("D3DKMTSetProcessSchedulingPriorityClass")
	pProcessInfo        = kernel32.NewProc("SetProcessInformation")
	pThreadPriority     = kernel32.NewProc("SetThreadPriority")
)

func monitorSize(id string) (int, int) {
	ms := listMonitors()
	if len(ms) == 0 {
		return 1920, 1080
	}
	a := pickArea(ms, id)
	return a.W, a.H
}

func monitorHz(id string) int {
	ms := listMonitors()
	if len(ms) > 0 {
		name, _ := windows.UTF16PtrFromString(pickArea(ms, id).ID)
		var dm [220]byte // DEVMODEW
		dm[68] = 220
		if r, _, _ := pEnumDisplaySet.Call(uintptr(unsafe.Pointer(name)), 0xffffffff, uintptr(unsafe.Pointer(&dm))); r != 0 {
			if hz := *(*uint32)(unsafe.Pointer(&dm[184])); hz > 1 && hz < 1000 {
				return int(hz)
			}
		}
	}
	return 60
}

func cursorVisible() bool {
	var ci cursorInfo
	ci.Size = uint32(unsafe.Sizeof(ci))
	r, _, _ := pGetCursorInfo.Call(uintptr(unsafe.Pointer(&ci)))
	return r == 0 || ci.Flags != 0
}

var boosts atomic.Int32

// gameBoost gibt dem Programm Vorrang, sonst wartet es hinter dem Spiel auf Prozessor und Grafikkarte.
func gameBoost() func() {
	set := func(class uint32, gpu uintptr) {
		p := windows.CurrentProcess()
		windows.SetPriorityClass(p, class)
		if pGPUPriority.Find() == nil {
			pGPUPriority.Call(uintptr(p), gpu)
		}
		if pProcessInfo.Find() == nil { // nicht drosseln, auch wenn dieses Programm kein sichtbares Fenster hat (Windows 11)
			t := [3]uint32{1, 1 | 4, 0}
			if class == windows.NORMAL_PRIORITY_CLASS {
				t[1] = 0
			}
			pProcessInfo.Call(uintptr(p), 4, uintptr(unsafe.Pointer(&t)), unsafe.Sizeof(t))
		}
	}
	if boosts.Add(1) == 1 {
		set(windows.HIGH_PRIORITY_CLASS, 4)
	}
	pBeginPeriod.Call(1)
	return func() {
		pEndPeriod.Call(1)
		if boosts.Add(-1) == 0 {
			set(windows.NORMAL_PRIORITY_CLASS, 2)
		}
	}
}

// ---- Grafikkarte: BGRA hinein, kodiertes Bild heraus ----

const gpuPool = 4

type gpuPipe struct {
	dev, ctx, vdev, vctx, enum, vp com
	src, in, mgr                   com
	nv, view                       [gpuPool]com
	k                              int
	w, h                           int
	enc                            *mfEncoder
	test                           bool // bei Fehlern offen lassen
}

func (p *gpuPipe) close() {
	if p.enc != nil {
		p.enc.free()
		p.enc = nil
	}
	p.mgr.release()
	for i := range p.nv {
		p.view[i].release()
		p.nv[i].release()
	}
	for _, c := range []*com{&p.in, &p.src, &p.vp, &p.enum, &p.vctx, &p.vdev, &p.ctx, &p.dev} {
		c.release()
	}
}

// open richtet alles auf dem Grafikadapter ad ein. sw×sh ist die Quelle (tall: so viel höher ist die Textur
// für das Testbild), w×h das Video.
func (p *gpuPipe) open(ad com, sw, sh, w, h, fps, kbit int, mask byte, pic []byte) (err error) {
	defer func() {
		if err != nil && !p.test {
			p.close()
		}
	}()
	p.w, p.h = w, h
	for _, flags := range []uintptr{0x820, 0x20} { // mit Videofunktionen; manche Treiber haben sie, lehnen das Kennzeichen aber ab
		r, _, _ := pCreateDevice.Call(uintptr(ad), 0, 0, flags, 0, 0, 7, uintptr(unsafe.Pointer(&p.dev)), 0, uintptr(unsafe.Pointer(&p.ctx)))
		if p.dev != 0 && p.ctx != 0 {
			err = nil
			break
		}
		err = fmt.Errorf("Grafikkarte nicht verwendbar: 0x%08X", uint32(r))
	}
	if err != nil {
		return err
	}
	if mt := p.dev.query(iidMultithread); mt != 0 {
		mt.call(5, 1)
		mt.release()
	}
	if dx := p.dev.query(iidDXGIDevice); dx != 0 {
		dx.call(10, 7)
		dx.release()
	}
	p.vdev, p.vctx = p.dev.query(iidVideoDevice), p.ctx.query(iidVideoContext)
	if p.vdev == 0 || p.vctx == 0 {
		return errors.New("Grafiktreiber ohne Videoprozessor")
	}
	desc := texDesc{W: uint32(sw), H: uint32(sh), Mips: 1, Array: 1, Format: 87, Samples: 1, Bind: 0x28}
	th := sh
	if pic != nil {
		th = len(pic) / 4 / sw
		desc.H = uint32(th)
		init := struct {
			p            uintptr
			pitch, slice uint32
		}{uintptr(unsafe.Pointer(&pic[0])), uint32(sw * 4), 0}
		err = p.dev.try("Textur", 5, uintptr(unsafe.Pointer(&desc)), uintptr(unsafe.Pointer(&init)), uintptr(unsafe.Pointer(&p.src)))
		runtime.KeepAlive(pic)
	} else {
		err = p.dev.try("Textur", 5, uintptr(unsafe.Pointer(&desc)), 0, uintptr(unsafe.Pointer(&p.src)))
	}
	if err != nil {
		return err
	}
	cd := struct{ format, in1, in2, iw, ih, out1, out2, ow, oh, usage uint32 }{0, uint32(fps), 1, uint32(sw), uint32(th), uint32(fps), 1, uint32(w), uint32(h), 1}
	if err = p.vdev.try("Videoprozessor suchen", 10, uintptr(unsafe.Pointer(&cd)), uintptr(unsafe.Pointer(&p.enum))); err != nil {
		return err
	}
	if err = p.vdev.try("Videoprozessor", 4, uintptr(p.enum), 0, uintptr(unsafe.Pointer(&p.vp))); err != nil {
		return err
	}
	vin := [4]uint32{0, 1, 0, 0}
	if err = p.vdev.try("Eingang", 8, uintptr(p.src), uintptr(p.enum), uintptr(unsafe.Pointer(&vin)), uintptr(unsafe.Pointer(&p.in))); err != nil {
		return err
	}
	vout := [4]uint32{1, 0, 0, 0}
	nd := texDesc{W: uint32(w), H: uint32(h), Mips: 1, Array: 1, Format: 103, Samples: 1}
	for i := range p.nv {
		for _, nd.Bind = range []uint32{0x420, 0x20} { // manche Treiber mögen das Kennzeichen für Encoder nicht
			if err = p.dev.try("NV12-Textur", 5, uintptr(unsafe.Pointer(&nd)), 0, uintptr(unsafe.Pointer(&p.nv[i]))); err == nil {
				if err = p.vdev.try("Ausgang", 9, uintptr(p.nv[i]), uintptr(p.enum), uintptr(unsafe.Pointer(&vout)), uintptr(unsafe.Pointer(&p.view[i]))); err == nil {
					break
				}
				p.nv[i].release()
			}
		}
		if err != nil {
			return err
		}
	}
	full, studio := uint32(2<<4), uint32(1<<2|1<<4) // RGB 0–255 nach BT.709, 16–235
	p.vctx.call(28, uintptr(p.vp), 0, uintptr(unsafe.Pointer(&full)))
	p.vctx.call(15, uintptr(p.vp), uintptr(unsafe.Pointer(&studio)))
	p.vctx.call(27, uintptr(p.vp), 0, 0)
	p.vctx.call(37, uintptr(p.vp), 0, 0) // keine „Bildverbesserung“ des Treibers
	p.crop(0, sw, sh)

	if pMFCreateManager.Find() != nil {
		return errors.New("Media Foundation zu alt")
	}
	if r, _, _ := pMFStartup.Call(0x20070, 1); bad(uint32(r)) {
		return fmt.Errorf("Media Foundation: 0x%08X", uint32(r))
	}
	var token uint32
	if r, _, _ := pMFCreateManager.Call(uintptr(unsafe.Pointer(&token)), uintptr(unsafe.Pointer(&p.mgr))); p.mgr == 0 {
		return fmt.Errorf("Geräteverwaltung: 0x%08X", uint32(r))
	}
	if err = p.mgr.try("Gerät anmelden", 7, uintptr(p.dev), uintptr(token)); err != nil {
		return err
	}
	e := &mfEncoder{w: w, h: h, fps: fps, rate: kbit, pipe: p}
	if err = e.open(mask); err != nil {
		return err
	}
	p.enc = e
	return nil
}

// crop wählt den Ausschnitt der Quelle; er ist gerade, damit beim Umrechnen nichts verschwimmt.
func (p *gpuPipe) crop(y, sw, sh int) {
	r := winRect{0, int32(y), int32(sw &^ 1), int32(y + sh&^1)}
	p.vctx.call(30, uintptr(p.vp), 0, 1, uintptr(unsafe.Pointer(&r)))
}

// convert rechnet die Quelle in die nächste NV12-Textur um und verpackt sie für den Encoder.
func (p *gpuPipe) convert() (s com, err error) {
	p.k = (p.k + 1) % gpuPool
	st := struct {
		enable, index, frame, past, future uint32
		a, in, b, c, d, e                  uintptr
	}{enable: 1, in: uintptr(p.in)}
	if err = p.vctx.try("Umrechnen", 53, uintptr(p.vp), uintptr(p.view[p.k]), 0, 1, uintptr(unsafe.Pointer(&st))); err != nil {
		return
	}
	var b com
	if r, _, _ := pMFCreateSurfaceBuf.Call(uintptr(unsafe.Pointer(iidTexture2D)), uintptr(p.nv[p.k]), 0, 0, uintptr(unsafe.Pointer(&b))); b == 0 {
		return 0, fmt.Errorf("Textur übergeben: 0x%08X", uint32(r))
	}
	defer b.release()
	var n uint32
	b.call(7, uintptr(unsafe.Pointer(&n)))
	b.call(6, uintptr(n))
	pMFCreateSample.Call(uintptr(unsafe.Pointer(&s)))
	if s == 0 {
		return 0, errors.New("zu wenig Speicher")
	}
	s.call(42, uintptr(b))
	return
}

func (p *gpuPipe) encode(key bool, wait time.Duration) ([]byte, bool, error) {
	return p.enc.feed(p.convert, key, wait)
}

// ---- Aufnahme ----

type gpuGame struct {
	pacer
	mon string // gewünschter Monitor, leer: der Hauptmonitor
	gpuPipe
	i     gameInfo
	dup   com
	desk  desktopFollower
	a     Monitor
	q     chan func()
	quit  chan struct{}
	want  atomic.Bool
	rate  atomic.Int32
	comp  atomic.Int32
	freq  int64
	kbit  int
	dirty bool
	safe  sync.Once // läuft stabil
	lag   atomic.Int32
	hold  atomic.Bool // hier oder drüben kommt ein Bild erst mit dem nächsten heraus
}

// Stürzt ein Grafiktreiber ab, reißt er dieses Programm mit, und das lässt sich nicht abfangen. Darum steht
// während der ersten Bilder ein Merkzettel auf der Platte. Liegt er beim nächsten Start noch da, bleibt
// diese Fassung beim Prozessor; eine neue versucht es wieder.
func gpuMark() string { return filepath.Join(dataDir(), "spiel.txt") }

var gpuTrying atomic.Int32

func gpuCrashed() bool {
	b, err := os.ReadFile(gpuMark())
	return err == nil && gpuTrying.Load() == 0 && string(b) == version
}
func gpuBegin() {
	if gpuTrying.Add(1) == 1 {
		os.WriteFile(gpuMark(), []byte(version), 0o600)
	}
}
func gpuEnd() {
	if gpuTrying.Add(-1) == 0 {
		os.Remove(gpuMark())
	}
}

var errGameBusy = errors.New("Bildschirm gerade nicht aufnehmbar")

func newGameSource(w gameWish, why string) (gameSource, error) {
	if why == "" && w.Codecs&(codecRaw|codecRaw12) == 0 {
		if gpuCrashed() {
			return newCPUGame(w, "Grafiktreiber beim letzten Versuch abgestürzt")
		}
		g, err := newGPUGame(w)
		if err == nil || errors.Is(err, errGameBusy) {
			return g, err
		}
		why = err.Error()
	}
	return newCPUGame(w, why)
}

func newGPUGame(w gameWish) (gameSource, error) {
	g := &gpuGame{q: make(chan func()), quit: make(chan struct{})}
	res := make(chan error, 1)
	go func() {
		runtime.LockOSThread() // Thread wird am Ende verworfen
		pThreadPriority.Call(uintptr(windows.CurrentThread()), 2)
		g.desk.follow(true)
		windows.CoInitializeEx(0, 0)
		gpuBegin()
		nvPower()
		err := g.openDup(w)
		if err != nil {
			gpuEnd()
		}
		res <- err
		for err == nil {
			select {
			case f := <-g.q:
				f()
			case <-g.quit:
				g.dup.release()
				g.gpuPipe.close()
				g.safe.Do(gpuEnd)
				return
			}
		}
	}()
	if err := <-res; err != nil {
		return nil, err
	}
	return g, nil
}

func (g *gpuGame) openDup(w gameWish) error {
	ms := listMonitors()
	if w.Monitor == "*" || len(ms) == 0 {
		return errors.New("alle Monitore zusammen gehen nur über den Prozessor")
	}
	if pCreateFactory.Find() != nil || pCreateDevice.Find() != nil {
		return errors.New("DirectX 11 fehlt")
	}
	g.mon = w.Monitor
	g.a = pickArea(ms, g.mon)
	ad, out, err := findOutput(g.a.ID)
	if err != nil {
		return err
	}
	defer ad.release()
	defer out.release()
	g.i = gameInfo{HW: true, GPU: true, Hz: monitorHz(g.a.ID)}
	g.i.W, g.i.H = gameSize(g.a.W, g.a.H, w.Height)
	g.i.FPS = vmon.rate(w.FPS, g.i.Hz)
	if g.kbit = w.Kbit; g.kbit == 0 {
		g.kbit = gameRate(g.i.W, g.i.H, g.i.FPS, w.Quality)
	}
	if err := g.open(ad, g.a.W, g.a.H, g.i.W, g.i.H, g.i.FPS, g.kbit, w.Codecs, nil); err != nil {
		return err
	}
	g.i.Codec, _, g.i.Name = g.enc.Info()
	g.i.Kbit = g.enc.rate
	o1 := out.query(iidOutput1)
	if o1 == 0 {
		g.gpuPipe.close()
		return errors.New("DXGI zu alt")
	}
	defer o1.release()
	if _, hr := o1.call(22, uintptr(g.dev), uintptr(unsafe.Pointer(&g.dup))); bad(hr) || g.dup == 0 {
		g.gpuPipe.close()
		if hr == 0x887A0004 { // gar nicht unterstützt
			return fmt.Errorf("DuplicateOutput: 0x%08X", hr)
		}
		return fmt.Errorf("%w (0x%08X)", errGameBusy, hr)
	}
	pQPF.Call(uintptr(unsafe.Pointer(&g.freq)))
	return nil
}

func (g *gpuGame) info() gameInfo   { return g.i }
func (g *gpuGame) key()             { g.want.Store(true) }
func (g *gpuGame) setRate(kbit int) { g.rate.Store(int32(kbit)) }
func (g *gpuGame) hurry()           { g.hold.Store(true) }
func (g *gpuGame) behind() int      { return int(g.lag.Load()) }
func (g *gpuGame) composed() int    { return int(g.comp.Swap(0)) }
func (g *gpuGame) close()           { close(g.quit) }
func (g *gpuGame) run(stop chan struct{}, gate func() bool, out func(gamePacket)) (err error) {
	done := make(chan struct{})
	g.q <- func() { defer close(done); err = g.loop(stop, gate, out) }
	<-done
	return
}

func (g *gpuGame) loop(stop chan struct{}, gate func() bool, out func(gamePacket)) error {
	step := time.Duration(0)
	if g.i.FPS < g.i.Hz {
		step = time.Second / time.Duration(g.i.FPS)
	}
	first, still, misses, frames := true, 0, 0, 0
	g.start(step)
	var past [16]struct { // Angaben zu den Bildern, die noch im Encoder stecken können
		at, fed time.Time
		wait    time.Duration
		still   bool
	}
	seen := time.Now()
	empty := 0 // vergebliche Versuche, das allererste Bild zu bekommen
	for {
		select {
		case <-stop:
			return nil
		default:
		}
		if r := int(g.rate.Swap(0)); r > 0 && r != g.enc.rate {
			g.enc.setRate(r)
		}
		if time.Since(g.desk.last) > 250*time.Millisecond && g.desk.follow(true) {
			return errGameSize // Sperrbildschirm oder UAC: neu aufbauen
		}
		if time.Since(seen) > time.Second { // Monitor weg oder ein anderer der Hauptmonitor: dorthin wechseln
			seen = time.Now()
			if ms := listMonitors(); len(ms) > 0 && pickArea(ms, g.mon) != g.a {
				return errGameSize
			}
		}
		if d := time.Until(g.next); d > 0 {
			time.Sleep(d)
		}
		if !gate() {
			time.Sleep(time.Millisecond)
			continue
		}
		pause := 50 * time.Millisecond
		if still < 2 && (g.hold.Load() || g.lag.Load() > 0) { // schnell nachschieben, sonst steht das neue Bild so lange fest
			pause = time.Second / time.Duration(g.i.FPS)
		}
		at, wait, got, err := g.acquire(pause)
		if err != nil {
			return err
		}
		if !got {
			// Nichts Neues. Das letzte Bild ein paarmal nachschieben, damit es scharf wird.
			if !g.dirty {
				// Ist der Monitor aus oder abgesteckt, meldet Windows oft gar kein Bild. BitBlt bekommt trotzdem eines.
				if empty++; empty > 20 {
					return errors.New("Aufnahme über die Grafikkarte liefert kein Bild (Monitor aus?)")
				}
				continue
			}
			if still >= 4 && !g.want.Load() {
				continue
			}
			still++
			at, wait = time.Now(), 0
		} else {
			still, g.dirty = 0, true
		}
		if step > 0 {
			g.advance(time.Now())
		}
		t := time.Now()
		m := &past[g.enc.n%int64(len(past))]
		m.at, m.fed, m.wait, m.still = at, t, wait, !got
		data, key, err := g.encode(g.want.Swap(false) || first, 100*time.Millisecond)
		if err != nil {
			return err
		}
		sent := false
		for ; len(data) > 0; data, key = g.enc.pop() {
			if first && !key {
				continue
			}
			sent, first = true, false
			m := past[g.enc.got%int64(len(past))]
			out(gamePacket{data: data, key: key, still: m.still, at: gameMs(m.at.Sub(gameStart)), wait: float32(gameMs(m.wait)), encd: float32(gameMs(time.Since(m.fed)))})
			g.lag.Store(int32(g.enc.n - 1 - g.enc.got))
		}
		if !sent {
			if misses++; misses > 50 {
				return errors.New("Encoder liefert keine Bilder mehr")
			}
			if first {
				g.want.Store(true)
			}
			continue
		}
		if misses = 0; frames < 120 {
			if frames++; frames == 120 {
				g.safe.Do(gpuEnd)
			}
		}
	}
}

// acquire wartet auf das nächste Bild und legt es in der Quelltextur ab. Bewegt sich nur der Zeiger, wartet es weiter.
func (g *gpuGame) acquire(pause time.Duration) (at time.Time, wait time.Duration, got bool, err error) {
	end := time.Now().Add(pause)
	for {
		var again bool
		at, wait, got, again, err = g.grab(max(1, int(time.Until(end)/time.Millisecond)))
		if !again || time.Now().After(end) {
			return
		}
	}
}

func (g *gpuGame) grab(ms int) (at time.Time, wait time.Duration, got bool, again bool, err error) {
	var info struct {
		present, mouse int64
		frames         uint32
		_              [28]byte
	}
	var res com
	_, hr := g.dup.call(8, uintptr(ms), uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(&res)))
	if hr == 0x887A0027 {
		return
	}
	if bad(hr) || res == 0 {
		return at, 0, false, false, fmt.Errorf("%w (0x%08X)", errGameSize, hr)
	}
	defer g.dup.call(14)
	defer res.release()
	if info.present == 0 && g.dirty { // nur der Zeiger; das allererste Bild trägt manchmal auch keine Zeit
		again = true
		return
	}
	g.comp.Add(int32(info.frames))
	t := res.query(iidTexture2D)
	if t == 0 {
		return at, 0, false, false, errGameSize
	}
	defer t.release()
	var desc texDesc
	t.call(10, uintptr(unsafe.Pointer(&desc)))
	if desc.Format != 87 { // z. B. HDR
		return at, 0, false, false, fmt.Errorf("Bildformat %d", desc.Format)
	}
	if int(desc.W) != g.a.W || int(desc.H) != g.a.H {
		return at, 0, false, false, fmt.Errorf("%w: Aufnahme %d×%d statt %d×%d", errGameSize, desc.W, desc.H, g.a.W, g.a.H)
	}
	g.ctx.call(47, uintptr(g.src), uintptr(t))
	var now int64
	pQPC.Call(uintptr(unsafe.Pointer(&now)))
	if g.freq > 0 && info.present > 0 && now > info.present {
		wait = min(time.Duration(float64(now-info.present)/float64(g.freq)*1e9), time.Second)
	}
	return time.Now().Add(-wait), wait, true, false, nil
}

// ---- Analyse ----

func benchEncoder(w gameWish, cpu bool) benchResult {
	res := make(chan benchResult, 1)
	go func() {
		runtime.LockOSThread()
		windows.CoInitializeEx(0, 0)
		var r benchResult
		err := errors.New("beim letzten Versuch abgestürzt")
		if cpu {
			err = errors.New("nur zum Vergleich")
		} else if !gpuCrashed() {
			gpuBegin()
			nvPower()
			r, err = benchGPU(w)
			gpuEnd()
		}
		if err != nil {
			log.Printf("Analyse ohne Grafikkarte: %v", err)
			r = benchCPU(w)
		}
		res <- r
	}()
	return <-res
}

func benchGPU(w gameWish) (r benchResult, err error) {
	ms := listMonitors()
	if len(ms) == 0 || pCreateFactory.Find() != nil || pCreateDevice.Find() != nil {
		return r, errors.New("kein Monitor")
	}
	a := pickArea(ms, w.Monitor)
	if w.Monitor == "*" {
		a = pickArea(ms, "")
	}
	ad, out, err := findOutput(a.ID)
	if err != nil {
		return r, err
	}
	out.release()
	defer ad.release()
	r.Codec, r.HW, r.GPU = w.Codecs, true, true
	r.W, r.H = gameSize(a.W, a.H, w.Height)
	kbit := w.Kbit
	if kbit == 0 {
		kbit = gameRate(r.W, r.H, 120, w.Quality)
	}
	var p gpuPipe
	if err = p.open(ad, a.W, a.H, r.W, r.H, 120, kbit, w.Codecs, benchPicture(a.W, a.H+256)); err != nil {
		return r, err
	}
	defer p.close()
	_, _, r.Name = p.enc.Info()
	t, n, sum := time.Now(), 0, time.Duration(0)
	for time.Since(t) < 900*time.Millisecond && n < 2000 {
		p.crop(n*8%256, a.W, a.H)
		s := time.Now()
		b, key, err := p.encode(n == 0, 100*time.Millisecond)
		if err != nil {
			return r, err
		}
		sum += time.Since(s)
		n++
		for ; len(b) > 0; b, key = p.enc.pop() {
			if len(r.clip) < 90 {
				r.clip = append(r.clip, gamePacket{data: b, key: key})
			}
		}
		r.Lag = int(p.enc.n - 1 - p.enc.got)
	}
	r.FPS, r.Ms = float64(n)/time.Since(t).Seconds(), gameMs(sum)/float64(n)
	return r, nil
}
