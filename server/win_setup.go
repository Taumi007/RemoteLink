//go:build windows && mini

package main

// Mini-Server für alte PCs (ab Windows 7, 32 Bit): eine einzelne EXE mit eigenem
// Einrichtungsfenster, weil die App dort nicht läuft.

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc/mgr"
)

const mini = true

var (
	shell32           = windows.NewLazySystemDLL("shell32.dll")
	pShellExecute     = shell32.NewProc("ShellExecuteW")
	pRegisterClass    = user32.NewProc("RegisterClassExW")
	pDefWindowProc    = user32.NewProc("DefWindowProcW")
	pGetMessage       = user32.NewProc("GetMessageW")
	pIsDialogMessage  = user32.NewProc("IsDialogMessageW")
	pTranslateMessage = user32.NewProc("TranslateMessage")
	pPostMessage      = user32.NewProc("PostMessageW")
	pPostQuit         = user32.NewProc("PostQuitMessage")
	pSendMessage      = user32.NewProc("SendMessageW")
	pShowWindow       = user32.NewProc("ShowWindow")
	pEnableWindow     = user32.NewProc("EnableWindow")
	pSetFocus         = user32.NewProc("SetFocus")
	pSetWindowText    = user32.NewProc("SetWindowTextW")
	pGetWindowText    = user32.NewProc("GetWindowTextW")
	pMessageBox       = user32.NewProc("MessageBoxW")
	pAdjustRect       = user32.NewProc("AdjustWindowRect")
	pFillRect         = user32.NewProc("FillRect")
	pDrawFocusRect    = user32.NewProc("DrawFocusRect")
	pDrawText         = user32.NewProc("DrawTextW")
	pCreateBrush      = gdi32.NewProc("CreateSolidBrush")
	pCreateFont       = gdi32.NewProc("CreateFontW")
	pSetTextColor     = gdi32.NewProc("SetTextColor")
	pSetBkColor       = gdi32.NewProc("SetBkColor")
	pGetDeviceCaps    = gdi32.NewProc("GetDeviceCaps")
)

// Farben als 0xBBGGRR, wie in der App
const (
	cBack  = 0x1b1817
	cField = 0x302b29
	cText  = 0xeeebe9
	cAcc   = 0x6696ff
	cDark  = 0x101010
	cBad   = 0x8080ff
)

const (
	idApply  = 1 // Eingabetaste
	idClose  = 2 // Esc
	idRemove = 3
	wmDone   = 0x8001
)

type wndClass struct {
	Size, Style              uint32
	Proc                     uintptr
	ClsExtra, WndExtra       int32
	Inst, Icon, Cursor, Back uintptr
	Menu, Name               *uint16
	IconSm                   uintptr
}

type drawItem struct {
	Type, ID, Item, Action, State uint32
	Hwnd, Dc                      uintptr
	Rc                            winRect
	Data                          uintptr
}

// Hält die letzten Texte fest, damit die Speicherbereinigung sie nicht während eines Aufrufs freigibt.
var keep [64]*uint16
var keepN int

func u16(s string) uintptr {
	p, _ := windows.UTF16PtrFromString(s)
	keep[keepN%len(keep)] = p
	keepN++
	return uintptr(unsafe.Pointer(p))
}

type setupWin struct {
	hwnd, state, pw1, pw2, apply, remove, msg uintptr
	back, field, acc                          uintptr
	busy, bad                                 bool
	result                                    chan string
}

func installed() bool {
	_, err := os.Stat(filepath.Join(dataDir(), "server.json"))
	return err == nil
}

func addresses() string {
	var out []string
	as, _ := net.InterfaceAddrs()
	for _, a := range as {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLoopback() && !n.IP.IsLinkLocalUnicast() && localAddr(n.IP) {
			out = append(out, n.IP.String())
		}
	}
	if len(out) == 0 {
		return "keine Netzwerkverbindung"
	}
	return strings.Join(out, ", ")
}

// setPassword richtet den Server mit neuem Passwort ein. Port 0 behält den bisherigen.
func setPassword(pw string, port int) error {
	c := Config{Salt: make([]byte, 16), Port: defaultPort, Strong: true}
	if old, err := loadConfig(filepath.Join(dataDir(), "server.json")); err == nil {
		c.Port, c.ViewOnly = old.Port, old.ViewOnly
	}
	if _, err := rand.Read(c.Salt); err != nil {
		return err
	}
	if port != 0 {
		c.Port = port
	}
	c.Key = deriveKey(pw, c.Salt)
	return installConfig(c)
}

func installConfig(c any) error {
	j, err := json.Marshal(c)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp("", "remotelink-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(j)
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return install(f.Name())
}

// silent richtet ohne Fenster und ohne Rückfrage ein, zum Beispiel über psexec. Das Ergebnis steht im
// Exitcode und auf Wunsch in einer Datei.
func silent(args []string) error {
	o, err := parseSilent(args)
	if o.Result != "" { // ein altes "ok" darf nicht stehen bleiben
		if e := os.Remove(o.Result); e != nil && !os.IsNotExist(e) {
			return e
		}
	}
	if err == nil {
		err = silentRun(o)
	}
	if o.Result != "" {
		msg := "ok"
		if err != nil {
			msg = err.Error()
		}
		if e := os.WriteFile(o.Result, []byte(msg), 0o600); err == nil {
			err = e
		}
	}
	return err
}

func silentRun(o silentOpts) error {
	// Zuerst die Datei: Das Passwort soll auch nach einem Fehler nicht liegen bleiben
	if o.PasswordFile != "" {
		pw, err := takePassword(o.PasswordFile)
		if err != nil {
			return err
		}
		o.Password = pw
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("Administratorrechte fehlen: %w", err)
	}
	m.Disconnect()
	if o.Uninstall {
		if exe, err := os.Executable(); err == nil && strings.EqualFold(filepath.Dir(exe), progDir()) {
			return errors.New("Zum Entfernen bitte eine Kopie aus einem anderen Ordner starten, Windows kann ein laufendes Programm nicht löschen.")
		}
		return uninstall()
	}
	if o.Password != "" {
		return setPassword(o.Password, o.Port)
	}
	if !installed() {
		return errors.New("Auf diesem PC ist noch kein Server eingerichtet. Bitte ein Passwort angeben.")
	}
	if o.Port == 0 {
		return install("-")
	}
	return installConfig(map[string]int{"port": o.Port})
}

func setup() error {
	// "setup" übergibt das Fenster sich selbst, wenn es nach Administratorrechten gefragt hat
	if a := os.Args[1:]; len(a) > 1 || len(a) == 1 && a[0] != "setup" {
		return silent(a)
	}
	runtime.LockOSThread()
	if !windows.GetCurrentProcessToken().IsElevated() {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		if r, _, _ := pShellExecute.Call(0, u16("runas"), u16(exe), u16("setup"), 0, 1); r <= 32 {
			return errors.New("Administratorrechte wurden nicht erteilt.")
		}
		return nil
	}
	w := &setupWin{result: make(chan string, 1)}
	return w.run()
}

func (w *setupWin) run() error {
	dc, _, _ := pGetDC.Call(0)
	dpi, _, _ := pGetDeviceCaps.Call(dc, 88)
	pReleaseDC.Call(0, dc)
	px := func(n int) uintptr { return uintptr(n * int(dpi) / 96) }
	brush := func(c uintptr) uintptr { b, _, _ := pCreateBrush.Call(c); return b }
	w.back, w.field, w.acc = brush(cBack), brush(cField), brush(cAcc)
	font := func(size, weight int) uintptr {
		f, _, _ := pCreateFont.Call(-px(size), 0, 0, 0, uintptr(weight), 0, 0, 0, 1, 0, 0, 5, 0, u16("Segoe UI"))
		return f
	}
	normal, big := font(15, 400), font(21, 600)

	cur, _, _ := pLoadCursorW.Call(0, 32512)
	name, _ := windows.UTF16PtrFromString("RemoteLinkMini")
	wc := wndClass{Proc: windows.NewCallback(w.proc), Cursor: cur, Back: w.back, Name: name}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if r, _, err := pRegisterClass.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		return err
	}
	const style = 0x00CA0000 // Titelleiste, Schließen, Minimieren
	rc := winRect{0, 0, int32(px(460)), int32(px(372))}
	pAdjustRect.Call(uintptr(unsafe.Pointer(&rc)), style, 0)
	width, height := uintptr(rc.R-rc.L), uintptr(rc.B-rc.T)
	sw, _, _ := pGetSystemMetrics.Call(0)
	sh, _, _ := pGetSystemMetrics.Call(1)
	h, _, err := pCreateWindow.Call(0, uintptr(unsafe.Pointer(name)), u16("RemoteLink Mini-Server"), style, (sw-width)/2, (sh-height)/2, width, height, 0, 0, 0, 0)
	if h == 0 {
		return err
	}
	w.hwnd = h
	add := func(class, text string, style uintptr, x, y, cx, cy int, id, f uintptr) uintptr {
		c, _, _ := pCreateWindow.Call(0, u16(class), u16(text), 0x50000000|style, px(x), px(y), px(cx), px(cy), h, id, 0, 0)
		pSendMessage.Call(c, 0x30, f, 1)
		return c
	}
	const tab, border, password, owner = 0x10000, 0x800000, 0x20 | 0x80, 0xB
	add("STATIC", "RemoteLink Mini-Server", 0, 22, 16, 416, 30, 0, big)
	w.state = add("STATIC", "", 0, 22, 54, 416, 64, 0, normal)
	add("STATIC", "Passwort (mindestens 14 Zeichen)", 0, 22, 128, 416, 22, 0, normal)
	w.pw1 = add("EDIT", "", tab|border|password, 22, 151, 416, 27, 0, normal)
	add("STATIC", "Passwort wiederholen", 0, 22, 188, 416, 22, 0, normal)
	w.pw2 = add("EDIT", "", tab|border|password, 22, 211, 416, 27, 0, normal)
	w.apply = add("BUTTON", "", tab|owner, 22, 254, 240, 36, idApply, normal)
	w.remove = add("BUTTON", "Server entfernen", tab|owner, 276, 254, 162, 36, idRemove, normal)
	w.msg = add("STATIC", "", 0, 22, 304, 416, 62, 0, normal)
	w.refresh()
	pShowWindow.Call(h, 5)
	pSetFocus.Call(w.pw1)

	// Zeiger erst im Aufruf umwandeln: Go kann den Stapel sonst verschieben
	m := new([48]byte)
	for {
		if r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(m)), 0, 0, 0); int32(r) <= 0 {
			return nil
		}
		if ok, _, _ := pIsDialogMessage.Call(h, uintptr(unsafe.Pointer(m))); ok == 0 {
			pTranslateMessage.Call(uintptr(unsafe.Pointer(m)))
			pDispatch.Call(uintptr(unsafe.Pointer(m)))
		}
	}
}

func text(h uintptr, s string) { pSetWindowText.Call(h, u16(s)) }

func field(h uintptr) string {
	var b [512]uint16
	pGetWindowText.Call(h, uintptr(unsafe.Pointer(&b)), uintptr(len(b)))
	return windows.UTF16ToString(b[:])
}

func (w *setupWin) refresh() {
	b := uintptr(1)
	if w.busy {
		b = 0
	}
	pEnableWindow.Call(w.apply, b)
	hn, _ := os.Hostname()
	if installed() {
		text(w.state, "Dieser PC ist freigegeben: "+hn+"\nAdresse: "+addresses()+"\nPasswort leer lassen, um das bisherige zu behalten.")
		text(w.apply, "Aktualisieren / Passwort ändern")
	} else {
		text(w.state, "Dieser PC ist noch nicht freigegeben. Lege ein Passwort fest, dann kannst du ihn mit RemoteLink fernsteuern.")
		text(w.apply, "Freigabe einschalten")
		b = 0
	}
	pEnableWindow.Call(w.remove, b)
}

func (w *setupWin) say(s string, bad bool) { w.bad = bad; text(w.msg, s) }

func (w *setupWin) start(what string, f func() error, ok string) {
	w.busy = true
	w.refresh()
	w.say(what, false)
	go func() {
		if err := f(); err != nil {
			w.result <- "!" + err.Error()
		} else {
			w.result <- ok
		}
		pPostMessage.Call(w.hwnd, wmDone, 0, 0)
	}()
}

func (w *setupWin) save() {
	a, b := field(w.pw1), field(w.pw2)
	if a == "" && b == "" && installed() {
		w.start("Wird aktualisiert …", func() error { return install("-") }, "Fertig. Der Server ist aktuell und läuft.")
		return
	}
	if err := checkPassword(a); err != nil {
		w.say(err.Error(), true)
		return
	}
	if a != b {
		w.say("Die beiden Passwörter sind nicht gleich.", true)
		return
	}
	w.start("Wird eingerichtet …", func() error { return setPassword(a, 0) },
		"Fertig. Der Server läuft und startet ab jetzt mit Windows. Dieses Fenster kannst du schließen.")
}

func (w *setupWin) proc(h, msg, wp, lp uintptr) uintptr {
	switch msg {
	case 0x0133, 0x0138: // Eingabefeld, Text
		bg, br, fg := uintptr(cBack), w.back, uintptr(cText)
		if msg == 0x0133 {
			bg, br = cField, w.field
		} else if lp == w.msg && w.bad {
			fg = cBad
		}
		pSetTextColor.Call(wp, fg)
		pSetBkColor.Call(wp, bg)
		return br
	case 0x002B: // Schaltfläche zeichnen
		w.draw((*drawItem)(ptr(lp)))
		return 1
	case 0x0111:
		switch {
		case wp>>16 != 0:
		case wp == idClose && !w.busy:
			pPostQuit.Call(0)
		case w.busy:
		case wp == idApply:
			w.save()
		case wp == idRemove && installed():
			if r, _, _ := pMessageBox.Call(h, u16("Server von diesem PC entfernen? Eine Fernsteuerung ist danach nicht mehr möglich."), u16("RemoteLink"), 0x24|0x100); r == 6 {
				w.start("Wird entfernt …", uninstall, "Der Server wurde entfernt.")
			}
		}
		return 0
	case wmDone:
		w.busy = false
		s := <-w.result
		if !strings.HasPrefix(s, "!") {
			text(w.pw1, "")
			text(w.pw2, "")
		}
		w.refresh()
		w.say(strings.TrimPrefix(s, "!"), strings.HasPrefix(s, "!"))
		return 0
	case 0x0010:
		if !w.busy {
			pPostQuit.Call(0)
		}
		return 0
	}
	r, _, _ := pDefWindowProc.Call(h, msg, wp, lp)
	return r
}

// Zeiger, den Windows in einer Nachricht übergibt
func ptr(p uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&p)) }

func (w *setupWin) draw(d *drawItem) {
	br, bg, fg := w.field, uintptr(cField), uintptr(cText)
	if d.State&4 != 0 { // nicht verfügbar
		fg = 0x807a78
	} else if d.ID == idApply {
		br, bg, fg = w.acc, cAcc, cDark
	}
	rc := uintptr(unsafe.Pointer(&d.Rc))
	pFillRect.Call(d.Dc, rc, br)
	pSetTextColor.Call(d.Dc, fg)
	pSetBkColor.Call(d.Dc, bg)
	var b [128]uint16
	pGetWindowText.Call(d.Hwnd, uintptr(unsafe.Pointer(&b)), uintptr(len(b)))
	pDrawText.Call(d.Dc, uintptr(unsafe.Pointer(&b)), ^uintptr(0), rc, 0x25)
	if d.State&0x10 != 0 {
		f := winRect{d.Rc.L + 3, d.Rc.T + 3, d.Rc.R - 3, d.Rc.B - 3}
		pDrawFocusRect.Call(d.Dc, uintptr(unsafe.Pointer(&f)))
	}
}
