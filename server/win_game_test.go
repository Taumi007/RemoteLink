//go:build windows && !mini

package main

import (
	"os"
	"os/exec"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestWindowsGame(t *testing.T) {
	defer gameBoost()()
	w, h := monitorSize("")
	t.Logf("Monitor %dx%d, %d Hz, Zeiger sichtbar %v, AES %.1f GB/s", w, h, monitorHz(""), cursorVisible(), cryptSpeed())
	if _, err := newGPUGame(gameWish{Codecs: codecHEVC | codecH264}); err != nil {
		t.Logf("ohne Grafikkarte erwartet: %v", err)
	} else {
		t.Log("läuft auf der Grafikkarte")
	}
	s, err := newGameSource(gameWish{Codecs: codecHEVC | codecH264, FPS: 30, Height: 720, Kbit: 8000}, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%+v", s.info())
	stop, n, keys := make(chan struct{}), 0, 0
	time.AfterFunc(2*time.Second, func() { s.key() })
	time.AfterFunc(3*time.Second, func() { close(stop) })
	if err := s.run(stop, func() bool { return true }, func(p gamePacket) {
		n++
		if p.key {
			keys++
		}
		if _, head := isKeyPacket(p.data, s.info().Codec); n == 1 && !head {
			t.Error("erstes Bild ohne Kopf")
		}
	}); err != nil {
		t.Fatal(err)
	}
	s.close()
	t.Logf("%d Bilder, %d Schlüsselbilder", n, keys)
	if n < 2 || keys < 2 {
		t.Error("zu wenig Bilder")
	}
	r := benchEncoder(gameWish{Codecs: codecH264, Height: 720}, false)
	t.Logf("Analyse %+v, %d Bilder", r.benchCase, len(r.clip))
	if r.Err != "" || r.FPS < 5 {
		t.Error("Analyse")
	}
}

func TestWindowsGuard(t *testing.T) {
	os.MkdirAll(dataDir(), 0o755)
	gpuBegin()
	if _, err := os.Stat(gpuMark()); err != nil || gpuCrashed() {
		t.Fatal("während des Versuchs", err)
	}
	gpuTrying.Store(0) // wie nach einem Absturz
	if !gpuCrashed() {
		t.Fatal("Absturz nicht erkannt")
	}
	s, err := newGameSource(gameWish{Codecs: codecH264}, "")
	if err != nil || s.info().GPU {
		t.Fatal("nimmt trotzdem die Grafikkarte", err)
	}
	s.close()
	gpuTrying.Store(1)
	gpuEnd()
	if gpuCrashed() {
		t.Fatal("Merkzettel bleibt liegen")
	}
}

// Umrechnen auf der Grafikkarte, soweit der Testrechner es kann: Farben im NV12-Bild nachmessen
func TestWindowsConvert(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	windows.CoInitializeEx(0, 0)
	ms := listMonitors()
	ad, out, err := findOutput(pickArea(ms, "").ID)
	if err != nil {
		t.Skip(err)
	}
	out.release()
	defer ad.release()
	const w, h = 640, 360
	pix := make([]byte, w*2*h*2*4)
	for i := 0; i < len(pix); i += 4 {
		pix[i], pix[i+1], pix[i+2], pix[i+3] = 40, 90, 200, 255
	}
	var p gpuPipe
	p.test = true
	err = p.open(ad, w*2, h*2, w, h, 60, 8000, codecH264, pix)
	if err != nil {
		t.Logf("kommt bis: %v", err)
	}
	if p.vp == 0 || p.mgr == 0 {
		t.Skip("kein Videoprozessor")
	}
	s, err := p.convert()
	if err != nil {
		t.Fatal(err)
	}
	s.release()
	d := texDesc{W: w, H: h, Mips: 1, Array: 1, Format: 103, Samples: 1, Usage: 3, CPU: 0x20000}
	var tex com
	if err := p.dev.try("Lesetextur", 5, uintptr(unsafe.Pointer(&d)), 0, uintptr(unsafe.Pointer(&tex))); err != nil {
		t.Fatal(err)
	}
	p.ctx.call(47, uintptr(tex), uintptr(p.nv[p.k]))
	var m struct {
		p          uintptr
		row, depth uint32
	}
	p.ctx.call(14, uintptr(tex), 0, 1, 0, uintptr(unsafe.Pointer(&m)))
	b := unsafe.Slice((*byte)(unsafe.Pointer(m.p)), int(m.row)*h*3/2)
	want := make([]byte, w*h*3/2)
	toNV12(want, pix, w*2, w, h)
	y, u, v := b[int(m.row)*100+100], b[int(m.row)*(h+50)+100], b[int(m.row)*(h+50)+101]
	t.Logf("Y %d U %d V %d, Prozessor %d %d %d", y, u, v, want[w*100+100], want[w*h+w*50+100], want[w*h+w*50+101])
	for i, x := range [][2]byte{{y, want[w*100+100]}, {u, want[w*h+w*50+100]}, {v, want[w*h+w*50+101]}} {
		if d := int(x[0]) - int(x[1]); d > 3 || d < -3 {
			t.Error("Farbe", i)
		}
	}
	p.test = false
	p.close()
}

// Nur mit PADTEST: installiert den Treiber und liest den Controller so, wie Spiele es tun (XInput).
func TestWindowsPads(t *testing.T) {
	if os.Getenv("PADTEST") == "" {
		t.Skip()
	}
	if err := newPads(nil).set(0, make([]byte, 12)); !padDriver() && err != errNoPad {
		t.Fatal("ohne Treiber: ", err)
	}
	at := time.Now()
	if err := installPadDriver(); err != nil {
		t.Fatal(err)
	}
	t.Logf("Treiber nach %v", time.Since(at))
	var big atomic.Int32
	p := newPads(func(n int, b, s byte) { big.Store(int32(b)) })
	state := []byte{0x10, 0x01, 0, 255, 0x40, 0, 0x80, 1, 0, 5, 0x7f, 0xff}
	if err := p.set(0, state); err != nil {
		t.Fatal(err)
	}
	dll := windows.NewLazySystemDLL("xinput1_4.dll")
	if dll.Load() != nil {
		dll = windows.NewLazySystemDLL("xinput9_1_0.dll")
	}
	get, set := dll.NewProc("XInputGetState"), dll.NewProc("XInputSetState")
	if err := get.Find(); err != nil {
		t.Skip("kein XInput: ", err)
	}
	type pad struct {
		packet         uint32
		buttons        uint16
		lt, rt         byte
		lx, ly, rx, ry int16
	}
	var st pad
	ok := false
	for i := 0; i < 50 && !ok; i++ {
		time.Sleep(200 * time.Millisecond)
		p.set(0, state)
		r, _, _ := get.Call(0, uintptr(unsafe.Pointer(&st)))
		ok = r == 0 && st.buttons == 0x1001
	}
	t.Logf("XInput %+v", st)
	if !ok {
		hub := p.(*pads)
		t.Logf("Treiber: %v, Nummer %d", hub.last, hub.on[0])
		for i := uintptr(0); i < 4; i++ {
			r, _, _ := get.Call(i, uintptr(unsafe.Pointer(&st)))
			t.Logf("XInput %d: %d %+v", i, r, st)
		}
		out, _ := exec.Command("powershell", "-NoProfile", "-Command", "Get-PnpDevice | ? { $_.FriendlyName -match 'xbox|vigem|nefarius|360' -or $_.InstanceId -match 'VID_045E' } | fl Status,FriendlyName,InstanceId,Problem; Get-ChildItem C:/Windows/INF/xusb*.inf,C:/Windows/System32/DriverStore/FileRepository -Filter xusb* | % FullName; (Get-CimInstance Win32_OperatingSystem).Caption").CombinedOutput()
		t.Logf("%s", out)
	}
	if !ok || st.rt != 255 || st.lx != 0x4000 || st.ly != -32767 || st.ry != 32767 {
		t.Fatal("Controller kommt nicht an")
	}
	v := struct{ l, r uint16 }{0xC800, 0}
	for i := 0; i < 20 && big.Load() == 0; i++ {
		set.Call(0, uintptr(unsafe.Pointer(&v)))
		time.Sleep(100 * time.Millisecond)
	}
	t.Logf("Vibration %d", big.Load())
	if big.Load() != 0xC8 {
		t.Error("Vibration kommt nicht zurück")
	}
	p.close()
	time.Sleep(time.Second)
	if r, _, _ := get.Call(0, uintptr(unsafe.Pointer(&st))); r == 0 {
		t.Error("Controller bleibt angesteckt")
	}
}
