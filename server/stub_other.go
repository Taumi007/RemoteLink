//go:build !windows

package main

// Nur zum Testen des Protokolls unter Linux.

import (
	"errors"
	"io/fs"
	"log"
	"os"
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
	return []Monitor{{"A", 0, 0, 1280, 720, true}, {"B", 1280, 0, 800, 600, false}}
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
	f.mon, f.w, f.h = m, 1280, 720
	if m == "B" {
		f.w, f.h = 800, 600
	}
	if m == "*" {
		f.w = 2080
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
	p := make([]byte, f.w*f.h*4)
	defer fakeMotion(p, f)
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
