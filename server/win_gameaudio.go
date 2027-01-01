//go:build windows && !mini

package main

// Spielton für Aufnahmen: alles, was dieser PC abspielt, außer einem Programm samt seinen Unterprozessen.
// So fehlt darin die Stimme aus RemoteLink selbst. Das kann Windows ab 10 Version 2004.

import (
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strconv"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pActivateAudio = windows.NewLazySystemDLL("mmdevapi.dll").NewProc("ActivateAudioInterfaceAsync")
	iidUnknown     = guid("00000000-0000-0000-C000-000000000046")
	iidAgile       = guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90")
	iidActivated   = guid("41D949AB-9862-444A-80F6-C261334DA5EB")
)

// activated ist das kleine Gegenstück, das Windows meldet, sobald die Aufnahme bereitsteht
type activated struct {
	table *[4]uintptr
	done  chan struct{}
}

var activatedTable = [4]uintptr{
	syscall.NewCallback(func(this uintptr, iid *windows.GUID, out *uintptr) uintptr {
		if *iid == *iidUnknown || *iid == *iidAgile || *iid == *iidActivated {
			*out = this
			return 0
		}
		*out = 0
		return 0x80004002
	}),
	syscall.NewCallback(func(uintptr) uintptr { return 2 }),
	syscall.NewCallback(func(uintptr) uintptr { return 1 }),
	syscall.NewCallback(func(this *activated, _ uintptr) uintptr { close(this.done); return 0 }),
}

// Wird Windows nicht rechtzeitig fertig, könnte es sich noch melden; deshalb bleiben diese Objekte bestehen
var activations []*activated

func openGameAudio(pid uint32, only bool) (com, error) {
	if pActivateAudio.Find() != nil {
		return 0, errors.New("geht erst ab Windows 10")
	}
	p := struct{ kind, pid, mode uint32 }{1, pid, 1}
	if only {
		p.mode = 0
	}
	v := struct {
		vt   uint16
		_    [3]uint16
		size uint32
		data unsafe.Pointer
	}{vt: 65, size: uint32(unsafe.Sizeof(p)), data: unsafe.Pointer(&p)}
	h := &activated{&activatedTable, make(chan struct{})}
	activations = append(activations, h)
	name, _ := windows.UTF16PtrFromString(`VAD\Process_Loopback`)
	var op com
	r, _, _ := pActivateAudio.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(iidAudioClient)), uintptr(unsafe.Pointer(&v)), uintptr(unsafe.Pointer(h)), uintptr(unsafe.Pointer(&op)))
	runtime.KeepAlive(&p)
	if bad(uint32(r)) || op == 0 {
		return 0, fmt.Errorf("Spielton: 0x%08X", uint32(r))
	}
	defer op.release()
	select {
	case <-h.done:
	case <-time.After(5 * time.Second):
		return 0, errors.New("Spielton: Windows antwortet nicht")
	}
	var hr uint32
	var ac com
	if err := op.try("Spielton", 3, uintptr(unsafe.Pointer(&hr)), uintptr(unsafe.Pointer(&ac))); err != nil {
		return 0, err
	}
	if bad(hr) || ac == 0 {
		return 0, fmt.Errorf("Spielton: 0x%08X", hr)
	}
	return ac, nil
}

// gameAudio schreibt 48 kHz, 16 Bit, Stereo nach w, bis stop geschlossen wird. Spielt nichts, kommt auch nichts.
func gameAudio(pid uint32, only bool, w io.Writer, stop <-chan struct{}) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	pCoInitializeEx.Call(0, 0)
	defer pCoUninitialize.Call()
	ac, err := openGameAudio(pid, only)
	if err != nil {
		return err
	}
	defer ac.release()
	f := waveFormat{Tag: 1, Channels: 2, Rate: 48000, Bytes: 192000, Block: 4, Bits: 16}
	// gemeinsam genutzt; Loopback, Umrechnung in unser Format
	if err := ac.try("Spielton", 3, 0, 0x20000|0x80000000|0x08000000, 2000000, 0, uintptr(unsafe.Pointer(&f)), 0); err != nil {
		return err
	}
	var cc com
	if err := ac.try("Spielton", 14, uintptr(unsafe.Pointer(iidCapture)), uintptr(unsafe.Pointer(&cc))); err != nil {
		return err
	}
	defer cc.release()
	if err := ac.try("Spielton", 10); err != nil {
		return err
	}
	defer ac.call(11)
	// Ein leeres Stück sagt: Die Aufnahme läuft, auch wenn gerade nichts zu hören ist
	if _, err := w.Write(make([]byte, 4)); err != nil {
		return err
	}
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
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
				return fmt.Errorf("Spielton: 0x%08X", hr)
			}
			if n == 0 {
				break
			}
			b := make([]byte, n*4)
			if fl&2 == 0 {
				copy(b, unsafe.Slice((*byte)(p), len(b)))
			}
			cc.call(4, uintptr(n))
			if _, err := w.Write(b); err != nil {
				return nil // die App ist weg
			}
		}
	}
}

// runGameAudio ist der Aufruf durch die App. Schließt sie die Eingabe, endet auch die Aufnahme.
func runGameAudio(args []string) error {
	if len(args) == 0 {
		return errors.New("Prozess fehlt")
	}
	pid, err := strconv.ParseUint(args[0], 10, 32)
	if err != nil {
		return err
	}
	stop := make(chan struct{})
	go func() { io.Copy(io.Discard, os.Stdin); close(stop) }()
	if err = gameAudio(uint32(pid), len(args) > 1 && args[1] == "nur", os.Stdout, stop); err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	return err
}
