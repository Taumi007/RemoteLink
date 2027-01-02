//go:build !windows

package main

// Nur zum Testen des Protokolls unter Linux.

import (
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

type Input interface {
	Key(keysym uint32, down bool)
	Pointer(mask, x, y int)
	Scan(code uint16, down bool)
	Wheel(x, y int)
	Move(mask, dx, dy int)
	ReleaseAll()
}
type nullInput struct{}

func (nullInput) Key(k uint32, d bool)  { log.Printf("key %x %v", k, d) }
func (nullInput) Pointer(m, x, y int)   { log.Printf("ptr %d %d %d", m, x, y) }
func (nullInput) Scan(c uint16, d bool) { log.Printf("scan %x %v", c, d) }
func (nullInput) Wheel(x, y int)        { log.Printf("wheel %d %d", x, y) }
func (nullInput) Move(m, x, y int)      { log.Printf("move %d %d %d", m, x, y) }
func (nullInput) ReleaseAll()           {}
func newInput(Capturer) Input           { return nullInput{} }
func keepAwake(bool)                    {}
func isService() bool                   { return false }
func sendSAS() error                    { return nil }
func lockWorkstation()                  {}
func privacyPossible() bool             { return true }
func lockFirst()                        { log.Print("PC gesperrt") }
func startPrivacy() (func(), error) {
	log.Print("ausgeblendet")
	return func() { log.Print("wieder sichtbar") }, nil
}
func hidden(fs.FileInfo) bool                { return false }
func impersonateUser() (func() error, error) { return func() error { return nil }, nil }
func drives() []fileEntry                    { return []fileEntry{{Name: "/", Path: "/", Dir: true}} }
func places() []fileEntry {
	h, _ := os.UserHomeDir()
	return []fileEntry{{Name: "Schreibtisch", Path: h, Dir: true}}
}
func listMonitors() []Monitor {
	fakeMu.Lock()
	defer fakeMu.Unlock()
	if v, ok := fakeModes["V"]; ok {
		return []Monitor{{"V", 0, 0, v.W, v.H, true}}
	}
	a, b := fakeModes["A"], fakeModes["B"]
	return []Monitor{{"A", 0, 0, a.W, a.H, true}, {"B", a.W, 0, b.W, b.H, false}}
}

var (
	fakeMu    sync.Mutex
	fakeModes = map[string]dispMode{"A": {1280, 720, 60}, "B": {800, 600, 60}}
)

func init() { // MONITOR=3440x1440: anderer Hauptmonitor
	a := fakeModes["A"]
	fmt.Sscanf(os.Getenv("MONITOR"), "%dx%d", &a.W, &a.H)
	fakeModes["A"] = a
}

func dataDir() string { return os.TempDir() }
func currentMode(id string) (dispMode, error) {
	fakeMu.Lock()
	defer fakeMu.Unlock()
	m, ok := fakeModes[id]
	if !ok {
		return m, errors.New("kein Monitor")
	}
	return m, nil
}

// Virtueller Monitor: VMON=none|off schaltet ihn im Testserver frei, NOMON=1: kein echter Monitor
var fakeVmon = os.Getenv("VMON")

func vmonState() string  { fakeMu.Lock(); defer fakeMu.Unlock(); return fakeVmon }
func realMonitor() bool  { return os.Getenv("NOMON") == "" }
func removeVmon()        {}
func installVmon() error { fakeMu.Lock(); defer fakeMu.Unlock(); fakeVmon = "off"; return nil }
func vmonOn(m dispMode) error {
	fakeMu.Lock()
	defer fakeMu.Unlock()
	if fakeVmon == "none" {
		return errors.New("Der Treiber für den virtuellen Monitor fehlt.")
	}
	fakeVmon, fakeModes["V"] = "on", m
	return nil
}

// Im Test kommt mit stray ein echter Monitor dazwischen
var stray atomic.Bool

func vmonAlone(dispMode) (bool, error) { return stray.Swap(false), nil }
func vmonOff() error {
	fakeMu.Lock()
	defer fakeMu.Unlock()
	if fakeVmon == "on" {
		fakeVmon = "off"
		delete(fakeModes, "V")
	}
	return nil
}
func listModes(id string) []dispMode {
	if id == "B" {
		return nil
	}
	if os.Getenv("MONITOR") != "" {
		return []dispMode{{1920, 1080, 60}, {2560, 1440, 60}, {3440, 1440, 60}}
	}
	return []dispMode{{1280, 720, 60}, {1024, 768, 60}, {1280, 544, 60}, {1720, 720, 60}}
}
func setMode(id string, m dispMode) error {
	log.Printf("Auflösung %s %v", id, m)
	fakeMu.Lock()
	defer fakeMu.Unlock()
	fakeModes[id] = m
	return nil
}
func setCustom(string, dispMode) error {
	return errors.New("Der Monitor dort bietet keine passende Auflösung an")
}
func resetMode(id string, old dispMode) error { return setMode(id, old) }
func resetModes()                             {}
func pickArea(ms []Monitor, id string) Monitor {
	for _, m := range ms {
		if m.ID == id || id == "" && m.Primary {
			return m
		}
	}
	return ms[0]
}
func clipboardLoop(in chan string, ch func(string)) {
	for t := range in {
		time.Sleep(50 * time.Millisecond)
		ch("Echo: " + t)
	}
}

type fake struct {
	mon  string
	w, h int
	n    int
	cur  bool
}

func askUser(_, text string, _ time.Duration) bool {
	log.Print(text)
	return os.Getenv("ASK") == "ja"
}
func endKey(on bool, _ func()) { log.Printf("Taste zum Beenden: %v", on) }
func restartPC(safe bool, t string) error {
	log.Printf("Neustart (abgesichert %v): %s", safe, t)
	return nil
}
func shutdownPC(t string) error { log.Printf("Herunterfahren: %s", t); return nil }
func launchApp(args ...string) error {
	if args[0] == "--cast-source" {
		return errors.New("nicht unterstützt")
	}
	log.Printf("App %q", args)
	return nil
}
func notice(t string)         { log.Print("Meldung: " + t) }
func selfUpdate(string) error { return errors.New("nicht unterstützt") }
func fetch(string, int64) ([]byte, error) {
	return nil, errors.New("nicht unterstützt")
}

const testSpeaker = true

func newCapturer(m string, _ bool) Capturer { f := &fake{}; f.Select(m); return f }
func (f *fake) Select(m string) {
	f.mon = m
	f.size()
}
func (f *fake) size() {
	ms := listMonitors()
	a := pickArea(ms, f.mon)
	if f.w, f.h = a.W, a.H; f.mon == "*" {
		f.w = ms[0].W + ms[1].W
	}
}
func (f *fake) Origin() (int, int) { return 0, 0 }
func (f *fake) Close()             {}
func (f *fake) Idle() (int, int)   { return f.w, f.h }
func (f *fake) Cursor() (*CursorImg, bool) {
	if os.Getenv("CURSOR") == "" || f.cur {
		return nil, false
	}
	f.cur = true
	c := &CursorImg{W: 64, H: 64, HotX: 10, HotY: 4, Pix: make([]byte, 64*64*4), Mask: make([]byte, 8*64)}
	for i := range c.Mask {
		c.Mask[i] = 255
	}
	return c, true
}
func (f *fake) Grab() (int, int, []byte, error) {
	f.n++
	f.size()
	p := make([]byte, f.w*f.h*4)
	defer fakeMotion(p, f)
	defer drawProbe(p, f.w)
	for y := 0; y < f.h; y++ {
		for x := 0; x < f.w; x++ {
			o := (y*f.w + x) * 4
			if y > 300 {
				p[o], p[o+1], p[o+2] = byte(x), byte(y), byte(x*y>>8)
			} else if (x/32+y/32)%2 == 0 {
				p[o+2] = 200
			}
			if y < 20 && x < (f.n*4)%f.w {
				p[o+1] = 255
			}
		}
	}
	return f.w, f.h, p, nil
}
func main() {
	cfg, err := loadConfig(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	log.Fatal(serve(cfg))
}
