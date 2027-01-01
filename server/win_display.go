//go:build windows && !mini

package main

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pChangeDisplay = user32.NewProc("ChangeDisplaySettingsExW")
	pGetPathSizes  = user32.NewProc("GetDisplayConfigBufferSizes")
	pQueryDisplay  = user32.NewProc("QueryDisplayConfig")
	pSetDisplay    = user32.NewProc("SetDisplayConfig")
	pDisplayInfo   = user32.NewProc("DisplayConfigGetDeviceInfo")
)

// DEVMODEW in der Fassung für Bildschirme
type devMode struct {
	Name               [32]uint16
	Spec, Driver       uint16
	Size, Extra        uint16
	Fields             uint32
	X, Y               int32
	Orientation, Fixed uint32
	_                  [5]uint16
	Form               [32]uint16
	LogPixels          uint16
	Bits, W, H         uint32
	Flags, Hz          uint32
	_                  [8]uint32
}

const (
	dmFields  = 0x40000 | 0x80000 | 0x100000 | 0x400000 // Farbtiefe, Breite, Höhe, Bildrate
	cdsTemp   = 4                                       // CDS_FULLSCREEN: nicht merken
	cdsTest   = 2
	interlace = 2
)

// onDesktop führt f auf einem Thread aus, der am sichtbaren Desktop hängt (auch Sperrbildschirm).
func onDesktop(f func() error) error {
	res := make(chan error)
	go func() {
		runtime.LockOSThread() // Thread wird danach verworfen
		var d desktopFollower
		d.follow(true)
		res <- f()
	}()
	return <-res
}

func enumMode(id string, i uintptr) (devMode, bool) {
	n, _ := windows.UTF16PtrFromString(id)
	var m devMode
	m.Size = uint16(unsafe.Sizeof(m))
	r, _, _ := pEnumDisplaySet.Call(uintptr(unsafe.Pointer(n)), i, uintptr(unsafe.Pointer(&m)))
	return m, r != 0
}

func currentMode(id string) (dispMode, error) {
	m, ok := enumMode(id, 0xffffffff)
	if !ok || m.W == 0 {
		return dispMode{}, fmt.Errorf("Monitor %q nicht gefunden", id)
	}
	return dispMode{int(m.W), int(m.H), int(m.Hz)}, nil
}

func listModes(id string) []dispMode {
	var out []dispMode
	for i := uintptr(0); i < 5000; i++ {
		m, ok := enumMode(id, i)
		if !ok {
			break
		}
		if m.Bits == 32 && m.Flags&interlace == 0 {
			out = append(out, dispMode{int(m.W), int(m.H), int(m.Hz)})
		}
	}
	return out
}

func setMode(id string, m dispMode) error {
	return onDesktop(func() error {
		n, _ := windows.UTF16PtrFromString(id)
		dm := devMode{Fields: dmFields, Bits: 32, W: uint32(m.W), H: uint32(m.H), Hz: uint32(m.Hz)}
		dm.Size = uint16(unsafe.Sizeof(dm))
		for _, flag := range []uintptr{cdsTest, cdsTemp} {
			if r, _, _ := pChangeDisplay.Call(uintptr(unsafe.Pointer(n)), uintptr(unsafe.Pointer(&dm)), 0, flag, 0); r != 0 {
				return fmt.Errorf("Windows lehnt %d×%d mit %d Hz ab (%d)", m.W, m.H, m.Hz, int32(r))
			}
		}
		// Balken statt Verzerrung. Kann der Treiber das nicht, gilt seine eigene Einstellung.
		pathConfig(id, func(p *dispPath, _ *dispModeInfo) { p.Scaling = 4 }, 0x400)
		return nil
	})
}

func resetMode(id string, old dispMode) error {
	return onDesktop(func() error {
		n, _ := windows.UTF16PtrFromString(id)
		pChangeDisplay.Call(uintptr(unsafe.Pointer(n)), 0, 0, 0, 0) // gemerkter Zustand
		if m, err := currentMode(id); err != nil || m.W != old.W || m.H != old.H {
			if r, _, _ := pSetDisplay.Call(0, 0, 0, 0, 0x80|0xf); r != 0 { // SDC_APPLY, gespeicherte Anordnung
				return fmt.Errorf("SetDisplayConfig %d", r)
			}
		}
		return nil
	})
}

func resetModes() {
	onDesktop(func() error {
		pChangeDisplay.Call(0, 0, 0, 0, 0)
		pSetDisplay.Call(0, 0, 0, 0, 0x80|0xf)
		return nil
	})
}

// DISPLAYCONFIG_PATH_INFO und DISPLAYCONFIG_MODE_INFO
type dispPath struct {
	SrcAdapter         [2]uint32
	SrcID, SrcMode     uint32
	SrcStatus          uint32
	DstAdapter         [2]uint32
	DstID, DstMode     uint32
	Tech, Rotation     uint32
	Scaling            uint32
	HzNum, HzDen, Scan uint32
	Available          int32
	DstStatus, Flags   uint32
}
type dispModeInfo struct {
	Type, ID uint32
	Adapter  [2]uint32
	W, H     uint32 // nur bei Type 1 (Quelle)
	Format   uint32
	X, Y     int32
	_        [7]uint32
}
type dispName struct {
	Type, Size uint32
	Adapter    [2]uint32
	ID         uint32
	Name       [32]uint16
}

// pathConfig ändert die Ausgabe eines Monitors, ohne dass Windows es sich merkt.
func pathConfig(id string, f func(*dispPath, *dispModeInfo), extra uintptr) error {
	var np, nm uint32
	if r, _, _ := pGetPathSizes.Call(2, uintptr(unsafe.Pointer(&np)), uintptr(unsafe.Pointer(&nm))); r != 0 || np == 0 || nm == 0 {
		return fmt.Errorf("GetDisplayConfigBufferSizes %d", r)
	}
	ps, ms := make([]dispPath, np), make([]dispModeInfo, nm)
	if r, _, _ := pQueryDisplay.Call(2, uintptr(unsafe.Pointer(&np)), uintptr(unsafe.Pointer(&ps[0])), uintptr(unsafe.Pointer(&nm)), uintptr(unsafe.Pointer(&ms[0])), 0); r != 0 {
		return fmt.Errorf("QueryDisplayConfig %d", r)
	}
	found := false
	for i := range ps[:np] {
		p := &ps[i]
		n := dispName{Type: 1, Adapter: p.SrcAdapter, ID: p.SrcID}
		n.Size = uint32(unsafe.Sizeof(n))
		if r, _, _ := pDisplayInfo.Call(uintptr(unsafe.Pointer(&n))); r == 0 && windows.UTF16ToString(n.Name[:]) == id && p.SrcMode < nm {
			f(p, &ms[p.SrcMode])
			found = true
		}
	}
	if !found {
		return fmt.Errorf("Monitor %q nicht gefunden", id)
	}
	for _, flag := range []uintptr{0x40, 0x80} { // erst prüfen, dann anwenden
		if r, _, _ := pSetDisplay.Call(uintptr(np), uintptr(unsafe.Pointer(&ps[0])), uintptr(nm), uintptr(unsafe.Pointer(&ms[0])), 0x20|flag|extra); r != 0 {
			return fmt.Errorf("SetDisplayConfig %d", r)
		}
	}
	return nil
}

// setCustom versucht eine Auflösung, die nicht in der Liste steht. Der Monitor behält sein Signal, die
// Grafikkarte setzt die Balken. Nicht jeder Treiber macht das mit.
func setCustom(id string, m dispMode) error {
	err := onDesktop(func() error {
		return pathConfig(id, func(p *dispPath, s *dispModeInfo) { s.W, s.H, p.Scaling = uint32(m.W), uint32(m.H), 4 }, 0)
	})
	if err != nil {
		return fmt.Errorf("Der Monitor dort bietet keine passende Auflösung an. Lege sie dort in der Grafiksoftware als eigene Auflösung an, z. B. %d×%d, dann nimmt RemoteLink sie. (%v)", m.W, m.H, err)
	}
	return nil
}
