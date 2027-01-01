//go:build windows && !mini

package main

import (
	"log"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Kurze Meldung unten rechts. Sie nimmt keinen Fokus und lässt Klicks durch.

var (
	pCreateFont = gdi32.NewProc("CreateFontW")
	pSolidBrush = gdi32.NewProc("CreateSolidBrush")
	pSysParams  = user32.NewProc("SystemParametersInfoW")
	noticeClass = windows.StringToUTF16Ptr("RemoteLinkMeldung")
	noticeQueue = make(chan string, 4)
	noticeText  []uint16
	noticeFont  uintptr
	noticeReady bool
)

func notice(t string) {
	select {
	case noticeQueue <- t:
	default:
	}
}

func init() {
	go func() {
		for t := range noticeQueue {
			privacy.mu.Lock()
			hidden := privacy.n > 0
			privacy.mu.Unlock()
			if hidden { // ausgeblendeter Bildschirm bleibt schwarz
				continue
			}
			done := make(chan struct{})
			go func() {
				defer close(done)
				runtime.LockOSThread() // Thread wird am Ende verworfen
				if err := showNotice(t, 7*time.Second); err != nil {
					log.Printf("Meldung: %v", err)
				}
			}()
			<-done
		}
	}()
}

var noticeProc = windows.NewCallback(func(h, msg, w, l uintptr) uintptr {
	if msg == 0x0F { // WM_PAINT
		var ps paintStruct
		dc, _, _ := pBeginPaint.Call(h, uintptr(unsafe.Pointer(&ps)))
		pSelectObject.Call(dc, noticeFont)
		pSetTextColor.Call(dc, 0xECE9E8)
		pSetBkMode.Call(dc, 1)
		r := [4]int32{ps.Rect[0] + 18, 14, 1 << 14, 1 << 14}
		r[0] = 18
		pDrawText.Call(dc, uintptr(unsafe.Pointer(&noticeText[0])), ^uintptr(0), uintptr(unsafe.Pointer(&r)), 0)
		pEndPaint.Call(h, uintptr(unsafe.Pointer(&ps)))
		return 0
	}
	r, _, _ := pDefWindowProc.Call(h, msg, w, l)
	return r
})

func showNotice(t string, d time.Duration) error {
	name, _ := windows.UTF16PtrFromString("Default")
	desk, _, e := pOpenDesktop.Call(uintptr(unsafe.Pointer(name)), 0, 0, 0x10000000)
	if desk == 0 {
		return e
	}
	if ok, _, e := pSetThreadDesktop.Call(desk); ok == 0 {
		return e
	}
	inst, _, _ := pPrivacyModule.Call(0)
	if !noticeReady {
		face, _ := windows.UTF16PtrFromString("Segoe UI")
		noticeFont, _, _ = pCreateFont.Call(^uintptr(18), 0, 0, 0, 500, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(face)))
		dark, _, _ := pSolidBrush.Call(0x28221F)
		c := wndClassEx{WndProc: noticeProc, Instance: inst, Background: dark, ClassName: noticeClass}
		c.Size = uint32(unsafe.Sizeof(c))
		if ok, _, e := pRegisterClassEx.Call(uintptr(unsafe.Pointer(&c))); ok == 0 {
			return e
		}
		noticeReady = true
	}
	noticeText, _ = windows.UTF16FromString("RemoteLink\n" + t)
	area := [4]int32{0, 0, int32(metric(0)), int32(metric(1))}
	pSysParams.Call(48, 0, uintptr(unsafe.Pointer(&area)), 0) // ohne Taskleiste
	w, ht := int32(430), int32(76+24*strings.Count(t, "\n"))
	h, _, e := pCreateWindow.Call(0x8|0x20|0x80|0x80000|0x8000000, uintptr(unsafe.Pointer(noticeClass)), 0, 0x80000000,
		uintptr(area[2]-w-16), uintptr(area[3]-ht-16), uintptr(w), uintptr(ht), 0, 0, inst, 0)
	if h == 0 {
		return e
	}
	defer pDestroyWindow.Call(h)
	pSetLayered.Call(h, 0, 245, 2)
	pSetWindowPos.Call(h, ^uintptr(0), 0, 0, 0, 0, 0x1|0x2|0x10|0x40)
	for end := time.Now().Add(d); time.Now().Before(end); {
		pMsgWait.Call(0, 0, 0, 100, 0x4FF)
		var msg [48]byte
		for {
			if ok, _, _ := pPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1); ok == 0 {
				break
			}
			pDispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
	}
	return nil
}
