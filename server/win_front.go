//go:build windows && !mini

package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pMonitorFromWindow = user32.NewProc("MonitorFromWindow")
	pWindowThreadPid   = user32.NewProc("GetWindowThreadProcessId")
)

// frontInfo sagt, welches Programm im Vordergrund ist und auf welchem Monitor, dazu alle Monitore, die an sind.
// So lässt sich erkennen, warum ein Spiel nicht im Bild ist.
func frontInfo() (s string) {
	v, _ := vddName()
	name := func(id string) string {
		if id != "" && id == v {
			return "virtuell"
		}
		return strings.TrimPrefix(id, `\\.\`)
	}
	var l []string
	for _, m := range listMonitors() {
		l = append(l, fmt.Sprintf("%s %d×%d %d Hz", name(m.ID), m.W, m.H, monitorHz(m.ID)))
	}
	onDesktop(func() error {
		w, _, _ := pGetForeground.Call()
		if w == 0 {
			return nil
		}
		var pid uint32
		pWindowThreadPid.Call(w, uintptr(unsafe.Pointer(&pid)))
		exe := "?"
		if h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid); err == nil {
			var b [512]uint16
			n := uint32(len(b))
			if windows.QueryFullProcessImageName(h, 0, &b[0], &n) == nil {
				exe = filepath.Base(windows.UTF16ToString(b[:n]))
			}
			windows.CloseHandle(h)
		}
		var mi monitorInfoEx
		mi.Size = uint32(unsafe.Sizeof(mi))
		if h, _, _ := pMonitorFromWindow.Call(w, 2); h != 0 {
			pGetMonitorInfo.Call(h, uintptr(unsafe.Pointer(&mi)))
		}
		s = exe + " auf " + name(windows.UTF16ToString(mi.Device[:])) + "; "
		return nil
	})
	return s + "Monitore an: " + strings.Join(l, ", ")
}
