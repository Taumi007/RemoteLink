//go:build windows

package main

import (
	"log"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pOpenClipboard  = user32.NewProc("OpenClipboard")
	pCloseClipboard = user32.NewProc("CloseClipboard")
	pEmptyClipboard = user32.NewProc("EmptyClipboard")
	pGetClipData    = user32.NewProc("GetClipboardData")
	pSetClipData    = user32.NewProc("SetClipboardData")
	pClipSeq        = user32.NewProc("GetClipboardSequenceNumber")
	pIsClipFmt      = user32.NewProc("IsClipboardFormatAvailable")
	pRegClipFmt     = user32.NewProc("RegisterClipboardFormatW")
	pCreateWindow   = user32.NewProc("CreateWindowExW")
	pDispatch       = user32.NewProc("DispatchMessageW")
	pGlobalAlloc    = kernel32.NewProc("GlobalAlloc")
	pGlobalLock     = kernel32.NewProc("GlobalLock")
	pGlobalUnlock   = kernel32.NewProc("GlobalUnlock")
	pGlobalFree     = kernel32.NewProc("GlobalFree")
	pGlobalSize     = kernel32.NewProc("GlobalSize")
	pMoveIn         = kernel32.NewProc("RtlMoveMemory")
)

func clipboardLoop(in chan string, changed func(string)) {
	runtime.LockOSThread()
	cls, _ := windows.UTF16PtrFromString("STATIC")
	hwnd, _, _ := pCreateWindow.Call(0, uintptr(unsafe.Pointer(cls)), 0, 0, 0, 0, 0, 0, ^uintptr(2), 0, 0, 0)
	name, _ := windows.UTF16PtrFromString("ExcludeClipboardContentFromMonitorProcessing")
	secret, _, _ := pRegClipFmt.Call(uintptr(unsafe.Pointer(name)))
	open := func() bool {
		for i := 0; i < 20; i++ {
			if ok, _, _ := pOpenClipboard.Call(hwnd); ok != 0 {
				return true
			}
			time.Sleep(20 * time.Millisecond)
		}
		return false
	}
	seq := func() uintptr { s, _, _ := pClipSeq.Call(); return s }
	last := seq()
	tick := time.NewTicker(250 * time.Millisecond)
	for {
		select {
		case t := <-in:
			if !open() {
				log.Print("Zwischenablage ist belegt")
				continue
			}
			t = strings.ReplaceAll(normNL(t), "\n", "\r\n")
			u := windows.StringToUTF16(strings.ReplaceAll(t, "\x00", ""))
			pEmptyClipboard.Call()
			h, _, _ := pGlobalAlloc.Call(2, uintptr(len(u)*2))
			if h != 0 {
				p, _, _ := pGlobalLock.Call(h)
				pMoveIn.Call(p, uintptr(unsafe.Pointer(&u[0])), uintptr(len(u)*2))
				pGlobalUnlock.Call(h)
				if ok, _, e := pSetClipData.Call(13, h); ok == 0 {
					log.Printf("Zwischenablage: %v", e)
					pGlobalFree.Call(h)
				}
			}
			pCloseClipboard.Call()
			last = seq()
		case <-tick.C:
			var msg [48]byte
			for {
				if ok, _, _ := pPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1); ok == 0 {
					break
				}
				pDispatch.Call(uintptr(unsafe.Pointer(&msg)))
			}
			s := seq()
			if s == last {
				continue
			}
			if has, _, _ := pIsClipFmt.Call(13); has == 0 {
				last = s
				continue
			}
			// Passwort-Manager kennzeichnen vertrauliche Inhalte: nicht übertragen
			if sec, _, _ := pIsClipFmt.Call(secret); sec != 0 {
				last = s
				continue
			}
			if !open() {
				continue
			}
			last = s
			var txt string
			if h, _, _ := pGetClipData.Call(13); h != 0 {
				n, _, _ := pGlobalSize.Call(h)
				p, _, _ := pGlobalLock.Call(h)
				if p != 0 && n >= 2 {
					buf := make([]uint16, n/2)
					pMoveIn.Call(uintptr(unsafe.Pointer(&buf[0])), p, uintptr(len(buf)*2))
					txt = windows.UTF16ToString(buf)
				}
				pGlobalUnlock.Call(h)
			}
			pCloseClipboard.Call()
			if txt != "" {
				changed(txt)
			}
		}
	}
}
