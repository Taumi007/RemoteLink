//go:build windows && !mini

package main

import (
	"errors"
	"log"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Bildschirm vor Ort ausblenden: ein schwarzes Fenster über allen Monitoren, das Windows aus jeder
// Aufnahme heraushält. Wer fernsteuert, sieht den Schreibtisch, wer davor sitzt, nur Schwarz.
// Eingaben vor Ort werden verschluckt; ferngesteuerte (injizierte) kommen durch das Fenster hindurch.

var (
	pRegisterClassEx  = user32.NewProc("RegisterClassExW")
	pDefWindowProc    = user32.NewProc("DefWindowProcW")
	pDestroyWindow    = user32.NewProc("DestroyWindow")
	pSetWindowPos     = user32.NewProc("SetWindowPos")
	pSetLayered       = user32.NewProc("SetLayeredWindowAttributes")
	pSetAffinity      = user32.NewProc("SetWindowDisplayAffinity")
	pGetAffinity      = user32.NewProc("GetWindowDisplayAffinity")
	pSetHook          = user32.NewProc("SetWindowsHookExW")
	pUnhook           = user32.NewProc("UnhookWindowsHookEx")
	pNextHook         = user32.NewProc("CallNextHookEx")
	pMsgWait          = user32.NewProc("MsgWaitForMultipleObjects")
	pGetWindowBand    = user32.NewProc("GetWindowBand")
	pInvalidate       = user32.NewProc("InvalidateRect")
	pBeginPaint       = user32.NewProc("BeginPaint")
	pEndPaint         = user32.NewProc("EndPaint")
	pDrawText         = user32.NewProc("DrawTextW")
	pOpenDesktop      = user32.NewProc("OpenDesktopW")
	pSetTextColor     = gdi32.NewProc("SetTextColor")
	pSetBkMode        = gdi32.NewProc("SetBkMode")
	pGetStockObject   = gdi32.NewProc("GetStockObject")
	pPrivacyModule    = kernel32.NewProc("GetModuleHandleW")
	privacyClass      = windows.StringToUTF16Ptr("RemoteLinkAusblenden")
	privacyText       = windows.StringToUTF16("Dieser PC wird gerade ferngesteuert.\nBildschirm, Maus und Tastatur sind so lange gesperrt.")
	privacyRegistered bool
)

const excludeFromCapture = 0x11 // ab Windows 10, Version 2004

type wndClassEx struct {
	Size, Style                        uint32
	WndProc                            uintptr
	ClsExtra, WndExtra                 int32
	Instance, Icon, Cursor, Background uintptr
	MenuName, ClassName                *uint16
	IconSm                             uintptr
}

type paintStruct struct {
	DC      uintptr
	Erase   int32
	Rect    [4]int32
	Restore int32
	Update  int32
	_       [32]byte
}

func privacyPossible() bool {
	v := windows.RtlGetVersion()
	return v.MajorVersion >= 10 && v.BuildNumber >= 19041
}

var privacyProc = windows.NewCallback(func(h, msg, w, l uintptr) uintptr {
	if msg == 0x0F { // WM_PAINT
		var ps paintStruct
		dc, _, _ := pBeginPaint.Call(h, uintptr(unsafe.Pointer(&ps)))
		pSetTextColor.Call(dc, 0x707070)
		pSetBkMode.Call(dc, 1)
		// je Monitor einmal
		vx, vy := metric(76), metric(77)
		for _, m := range listMonitors() {
			r := [4]int32{int32(m.X - vx), int32(m.Y - vy + m.H/2 - 40), int32(m.X - vx + m.W), int32(m.Y - vy + m.H)}
			pDrawText.Call(dc, uintptr(unsafe.Pointer(&privacyText[0])), ^uintptr(0), uintptr(unsafe.Pointer(&r)), 1)
		}
		pEndPaint.Call(h, uintptr(unsafe.Pointer(&ps)))
		return 0
	}
	r, _, _ := pDefWindowProc.Call(h, msg, w, l)
	return r
})

func metric(i int) int { v, _, _ := pGetSystemMetrics.Call(uintptr(i)); return int(int32(v)) }

// Echte Tasten und Mausbewegungen verschlucken. Bit 4 bzw. 0 der Kennzeichen: von einem Programm erzeugt.
var hookKeys = windows.NewCallback(func(code, w uintptr, k *[4]uint32) uintptr {
	if int32(code) >= 0 && k[2]&0x10 == 0 {
		return 1
	}
	r, _, _ := pNextHook.Call(0, code, w, uintptr(unsafe.Pointer(k)))
	return r
})
var hookMouse = windows.NewCallback(func(code, w uintptr, k *[4]uint32) uintptr {
	if int32(code) >= 0 && k[3]&1 == 0 {
		return 1
	}
	r, _, _ := pNextHook.Call(0, code, w, uintptr(unsafe.Pointer(k)))
	return r
})

// startPrivacy blendet aus und liefert eine Funktion, die alles rückgängig macht. Stirbt der Prozess,
// räumt Windows Fenster und Sperre selbst weg.
func startPrivacy() (func(), error) {
	if !privacyPossible() {
		return nil, errors.New("Das Ausblenden braucht dort Windows 10 (Version 2004) oder neuer.")
	}
	ready, stop, done := make(chan error, 1), make(chan struct{}), make(chan struct{})
	go func() {
		runtime.LockOSThread() // Thread wird am Ende verworfen
		defer close(done)
		if err := runPrivacy(ready, stop); err != nil {
			ready <- err
		}
	}()
	if err := <-ready; err != nil {
		return nil, err
	}
	return func() { close(stop); <-done }, nil
}

func runPrivacy(ready chan error, stop chan struct{}) error {
	name, _ := windows.UTF16PtrFromString("Default")
	desk, _, e := pOpenDesktop.Call(uintptr(unsafe.Pointer(name)), 0, 0, 0x10000000)
	if desk == 0 {
		return e
	}
	if ok, _, e := pSetThreadDesktop.Call(desk); ok == 0 {
		return e
	}
	inst, _, _ := pPrivacyModule.Call(0)
	if !privacyRegistered {
		black, _, _ := pGetStockObject.Call(4)
		c := wndClassEx{WndProc: privacyProc, Instance: inst, Background: black, ClassName: privacyClass}
		c.Size = uint32(unsafe.Sizeof(c))
		if ok, _, e := pRegisterClassEx.Call(uintptr(unsafe.Pointer(&c))); ok == 0 {
			return e
		}
		privacyRegistered = true
	}
	// TOPMOST, TRANSPARENT (Klicks gehen durch), TOOLWINDOW, LAYERED, NOACTIVATE
	h, _, e := pCreateWindow.Call(0x8|0x20|0x80|0x80000|0x8000000, uintptr(unsafe.Pointer(privacyClass)), 0, 0x80000000,
		0, 0, 0, 0, 0, 0, inst, 0)
	if h == 0 {
		return e
	}
	defer pDestroyWindow.Call(h)
	pSetLayered.Call(h, 0, 255, 2)
	var got uint32
	ok, _, _ := pSetAffinity.Call(h, excludeFromCapture)
	pGetAffinity.Call(h, uintptr(unsafe.Pointer(&got)))
	if ok == 0 || got != excludeFromCapture {
		return errors.New("Dieses Windows kann den Bildschirm nicht nur vor Ort ausblenden.")
	}
	// Ebene prüfen: Darunter blieben Startmenü und Benachrichtigungen vor Ort sichtbar
	pSetWindowPos.Call(h, ^uintptr(0), 0, 0, 0, 0, 0x13)
	if pGetWindowBand.Find() == nil {
		var band uint32
		if ok, _, _ := pGetWindowBand.Call(h, uintptr(unsafe.Pointer(&band))); ok != 0 && band != 2 {
			log.Printf("Fensterebene %d", band)
			return errors.New("Startmenü und Benachrichtigungen blieben dort sichtbar. Bitte den Server auf dem anderen PC neu einrichten.")
		}
	}
	k, _, e1 := pSetHook.Call(13, hookKeys, inst, 0)
	m, _, e2 := pSetHook.Call(14, hookMouse, inst, 0)
	if k == 0 || m == 0 {
		log.Printf("Eingabesperre: %v %v", e1, e2)
	}
	defer pUnhook.Call(k)
	defer pUnhook.Call(m)
	area, last := [4]int{}, time.Time{}
	for {
		if time.Since(last) > 300*time.Millisecond { // neue Monitore mit abdecken und ganz oben bleiben
			last = time.Now()
			flags := uintptr(0x10 | 0x40) // NOACTIVATE, SHOWWINDOW
			a := [4]int{metric(76), metric(77), metric(78), metric(79)}
			pSetWindowPos.Call(h, ^uintptr(0), uintptr(a[0]), uintptr(a[1]), uintptr(a[2]), uintptr(a[3]), flags)
			if a != area {
				area = a
				pInvalidate.Call(h, 0, 1)
			}
			if ready != nil {
				log.Print("Bildschirm vor Ort ausgeblendet")
				ready <- nil
				ready = nil
			}
		}
		pMsgWait.Call(0, 0, 0, 100, 0x4FF)
		var msg [48]byte
		for {
			if ok, _, _ := pPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1); ok == 0 {
				break
			}
			pDispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
		select {
		case <-stop:
			log.Print("Bildschirm vor Ort wieder sichtbar")
			return nil
		default:
		}
	}
}

// inputDesktop: "Default" ist der normale Schreibtisch, "Winlogon" der Sperrbildschirm
func inputDesktop() string {
	h, _, _ := pOpenInputDesktop.Call(0, 0, 1)
	if h == 0 {
		return ""
	}
	defer pCloseDesktop.Call(h)
	var buf [128]uint16
	var n uint32
	pGetUserObjectInfo.Call(h, 2, uintptr(unsafe.Pointer(&buf)), unsafe.Sizeof(buf), uintptr(unsafe.Pointer(&n)))
	return windows.UTF16ToString(buf[:])
}

// lockFirst sperrt den PC und wartet, bis der Sperrbildschirm wirklich da ist
func lockFirst() {
	lockWorkstation()
	for i := 0; i < 50; i++ {
		if d := inputDesktop(); d != "Default" && d != "" {
			time.Sleep(500 * time.Millisecond)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	log.Print("Der PC ließ sich nicht sperren")
}
