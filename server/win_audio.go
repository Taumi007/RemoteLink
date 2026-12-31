//go:build windows

package main

// Aufnahme dessen, was Windows gerade abspielt (WASAPI "Loopback", ab Windows 7).

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	ole32            = windows.NewLazySystemDLL("ole32.dll")
	pCoInitializeEx  = ole32.NewProc("CoInitializeEx")
	pCoUninitialize  = ole32.NewProc("CoUninitialize")
	pCoCreate        = ole32.NewProc("CoCreateInstance")
	pCoFree          = ole32.NewProc("CoTaskMemFree")
	clsDevices       = guid("BCDE0395-E52F-467C-8E3D-C4579291692E")
	iidDevices       = guid("A95664D2-9614-4F35-A746-DE8DB63617E6")
	iidAudioClient   = guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2")
	iidCapture       = guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317")
	iidVolume        = guid("5CDF2C82-841E-4546-9722-0CF74078229A")
	fmtFloat         = guid("00000003-0000-0010-8000-00AA00389B71")
	errNoSoundDevice = errors.New("kein Tonausgang")
)

// Packungsfrei gelesen, weil WAVEFORMATEX nur 18 Bytes hat
type waveFormat struct {
	Tag, Channels    uint16
	Rate, Bytes      uint32
	Block, Bits, Ext uint16
}

func devices() (com, error) {
	var e com
	if r, _, _ := pCoCreate.Call(uintptr(unsafe.Pointer(clsDevices)), 0, 23, uintptr(unsafe.Pointer(iidDevices)), uintptr(unsafe.Pointer(&e))); bad(uint32(r)) || e == 0 {
		return 0, fmt.Errorf("Tongeräte: 0x%08X", uint32(r))
	}
	return e, nil
}

// speaker liefert die Standardausgabe und ihre Kennung
func speaker(e com) (com, string, error) {
	var d com
	if err := e.try("Tonausgang", 4, 0, 0, uintptr(unsafe.Pointer(&d))); err != nil || d == 0 {
		return 0, "", errNoSoundDevice
	}
	var p *uint16
	id := ""
	if err := d.try("Kennung", 5, uintptr(unsafe.Pointer(&p))); err == nil && p != nil {
		id = windows.UTF16PtrToString(p)
		pCoFree.Call(uintptr(unsafe.Pointer(p)))
	}
	return d, id, nil
}

// Stummschalten gilt, solange mindestens eine Verbindung es will. Eine Merkdatei sorgt dafür, dass der
// PC nach einem Absturz nicht stumm bleibt.
var muted struct {
	sync.Mutex
	n       map[string]int
	restore map[string]bool
}

func muteFile() string { return filepath.Join(dataDir(), "stumm") }

func setMute(d com, on bool) (was bool, err error) {
	var v com
	if err = d.try("Lautstärke", 3, uintptr(unsafe.Pointer(iidVolume)), 23, 0, uintptr(unsafe.Pointer(&v))); err != nil {
		return
	}
	defer v.release()
	var m int32
	v.call(15, uintptr(unsafe.Pointer(&m)))
	x := uintptr(0)
	if on {
		x = 1
	}
	return m != 0, v.try("stumm", 14, x, 0)
}

func hush(d com, id string) func() {
	muted.Lock()
	defer muted.Unlock()
	if muted.n == nil {
		muted.n, muted.restore = map[string]int{}, map[string]bool{}
	}
	if muted.n[id] == 0 {
		was, err := setMute(d, true)
		if err != nil {
			log.Printf("Ton: %v", err)
			return func() {}
		}
		muted.restore[id] = !was
		if !was && asAgent {
			os.WriteFile(muteFile(), nil, 0o600)
		}
	}
	muted.n[id]++
	return func() {
		muted.Lock()
		defer muted.Unlock()
		if muted.n[id]--; muted.n[id] == 0 && muted.restore[id] {
			setMute(d, false)
			os.Remove(muteFile())
		}
	}
}

func unmuteAfterCrash() {
	if _, err := os.Stat(muteFile()); err != nil {
		return
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	pCoInitializeEx.Call(0, 0)
	defer pCoUninitialize.Call()
	if e, err := devices(); err == nil {
		defer e.release()
		if d, _, err := speaker(e); err == nil {
			setMute(d, false)
			d.release()
			os.Remove(muteFile())
		}
	}
}

func captureAudio(o *audioOut, mute bool, stop chan struct{}) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	pCoInitializeEx.Call(0, 0)
	defer pCoUninitialize.Call()
	said := ""
	for {
		err := captureDevice(o, mute, stop)
		if err == nil {
			return
		}
		if s := err.Error(); s != said {
			said = s
			log.Printf("Ton: %v", err)
			if err == errNoSoundDevice {
				o.info(map[string]any{"error": "Am anderen PC ist kein Lautsprecher und kein Tonausgang eingerichtet."})
			}
		}
		select {
		case <-stop:
			return
		case <-time.After(time.Second):
		}
	}
}

var errDeviceChanged = errors.New("Tonausgang gewechselt")

// captureDevice läuft bis stop (nil) oder bis sich am Gerät etwas ändert (Fehler, dann neu öffnen).
func captureDevice(o *audioOut, mute bool, stop chan struct{}) error {
	e, err := devices()
	if err != nil {
		return err
	}
	defer e.release()
	d, id, err := speaker(e)
	if err != nil {
		return err
	}
	defer d.release()
	var ac, cc com
	if err := d.try("Tonaufnahme", 3, uintptr(unsafe.Pointer(iidAudioClient)), 23, 0, uintptr(unsafe.Pointer(&ac))); err != nil {
		return err
	}
	defer ac.release()
	var wf *waveFormat
	if err := ac.try("Tonformat", 8, uintptr(unsafe.Pointer(&wf))); err != nil {
		return err
	}
	f := *wf
	float := f.Tag == 3
	if f.Tag == 0xFFFE && f.Ext >= 22 { // WAVEFORMATEXTENSIBLE: Unterart ab Byte 24
		float = *(*windows.GUID)(unsafe.Add(unsafe.Pointer(wf), 24)) == *fmtFloat
	}
	args := []uintptr{0, 0x20000} // gemeinsam genutzt, Loopback
	args = append(args, words(2000000)...)
	args = append(args, words(0)...)
	err = ac.try("Tonaufnahme", 3, append(args, uintptr(unsafe.Pointer(wf)), 0)...)
	pCoFree.Call(uintptr(unsafe.Pointer(wf)))
	if err != nil {
		return err
	}
	ch, bits := int(f.Channels), int(f.Bits)
	if ch == 0 || !(float && bits == 32) && !(!float && (bits == 16 || bits == 24 || bits == 32)) {
		return fmt.Errorf("unbekanntes Tonformat %+v", f)
	}
	if err := ac.try("Tonaufnahme", 14, uintptr(unsafe.Pointer(iidCapture)), uintptr(unsafe.Pointer(&cc))); err != nil {
		return err
	}
	defer cc.release()
	if mute {
		defer hush(d, id)()
	}
	if err := ac.try("Tonaufnahme", 10); err != nil {
		return err
	}
	defer ac.call(11)
	o.format(int(f.Rate))
	log.Printf("Ton läuft: %d Hz, %d Kanäle", f.Rate, ch)
	var buf []float32
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	check := time.Now()
	for {
		select {
		case <-stop:
			return nil
		case <-tick.C:
		}
		for {
			var p unsafe.Pointer
			var n, fl uint32
			_, hr := cc.call(3, uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&n)), uintptr(unsafe.Pointer(&fl)), 0, 0)
			if bad(hr) {
				return fmt.Errorf("Tonaufnahme: 0x%08X", hr)
			}
			if n == 0 { // S_BUFFER_EMPTY
				break
			}
			buf = buf[:0]
			for i, k := 0, int(n)*ch; i < k; i++ {
				var v float32
				switch q := unsafe.Add(p, i*bits/8); {
				case fl&2 != 0: // ausdrücklich still, Inhalt ist ungültig
				case float:
					v = *(*float32)(q)
				case bits == 16:
					v = float32(*(*int16)(q)) / 32768
				case bits == 24:
					b := *(*[3]byte)(q)
					v = float32(int32(uint32(b[0])<<8|uint32(b[1])<<16|uint32(b[2])<<24)) / (1 << 31)
				default:
					v = float32(*(*int32)(q)) / (1 << 31)
				}
				buf = append(buf, v)
			}
			cc.call(4, uintptr(n))
			o.samples(buf, ch)
		}
		if time.Since(check) > time.Second {
			check = time.Now()
			d2, id2, err := speaker(e)
			if err != nil {
				return err
			}
			d2.release()
			if id2 != id {
				return errDeviceChanged
			}
		}
	}
}

// words zerlegt eine 64-Bit-Zahl so, wie sie als Parameter übergeben wird: auf 32-Bit-Windows in zwei Teilen
func words(v uint64) []uintptr {
	if unsafe.Sizeof(uintptr(0)) == 4 {
		return []uintptr{uintptr(uint32(v)), uintptr(uint32(v >> 32))}
	}
	return []uintptr{uintptr(v)}
}
