//go:build windows && !mini

package main

// Neustart aus der Ferne, auch in den abgesicherten Modus, und die Tastenkombination zum Beenden.

import (
	"errors"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	pRegHotKey   = user32.NewProc("RegisterHotKey")
	pUnregHotKey = user32.NewProc("UnregisterHotKey")
)

const (
	safeService = `SYSTEM\CurrentControlSet\Control\SafeBoot\Network\` + svcName
	runOnce     = `SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce`
	runOnceName = "*RemoteLinkNormalstart" // der Stern lässt es auch im abgesicherten Modus laufen
)

func safeBooted() bool { return metric(67) != 0 }

// bitlocker meldet, ob das Systemlaufwerk gerade geschützt ist. Ein geänderter Startmodus kann dann
// den Wiederherstellungsschlüssel verlangen, und den kann aus der Ferne niemand eintippen.
func bitlocker() bool {
	c := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "manage-bde.exe"), "-status", os.Getenv("SystemDrive"), "-protectionaserrorlevel")
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	return c.Run() == nil
}

func restartPC(safe bool, text string) error {
	if safe {
		if !asAgent {
			return errors.New("Der abgesicherte Modus geht nur, wenn der Server als Dienst eingerichtet ist.")
		}
		if bitlocker() {
			return errors.New("Auf dem Systemlaufwerk ist BitLocker aktiv. Beim Start im abgesicherten Modus kann Windows dann den Wiederherstellungsschlüssel verlangen, und der PC wäre nicht mehr erreichbar. Deshalb startet RemoteLink ihn so nicht.")
		}
		if err := enterSafeMode(); err != nil {
			leaveSafeMode()
			return errors.New("Der abgesicherte Modus ließ sich nicht vorbereiten: " + err.Error())
		}
	}
	if err := run("shutdown.exe", "/r", "/f", "/t", "4", "/c", text); err != nil {
		if safe {
			leaveSafeMode()
		}
		return errors.New("Windows hat den Neustart abgelehnt: " + err.Error())
	}
	return nil
}

func shutdownPC(text string) error {
	if err := run("shutdown.exe", "/s", "/f", "/t", "4", "/c", text); err != nil {
		return errors.New("Windows hat das Herunterfahren abgelehnt: " + err.Error())
	}
	return nil
}

func enterSafeMode() error {
	k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, safeService, registry.SET_VALUE)
	if err != nil {
		return err
	}
	err = k.SetStringValue("", "Service")
	k.Close()
	if err != nil {
		return err
	}
	// Zweites Netz, falls der Dienst dort nicht anläuft: die nächste Anmeldung stellt auf normal zurück
	if k, err = registry.OpenKey(registry.LOCAL_MACHINE, runOnce, registry.SET_VALUE); err != nil {
		return err
	}
	err = k.SetStringValue(runOnceName, `bcdedit.exe /deletevalue {current} safeboot`)
	k.Close()
	if err != nil {
		return err
	}
	return run("bcdedit.exe", "/set", "{current}", "safeboot", "network")
}

// leaveSafeMode sorgt dafür, dass der nächste Start wieder ein normaler ist. Der Dienst ruft das bei
// jedem Start auf; zu tun gibt es nur etwas, wenn RemoteLink den Modus selbst eingeschaltet hat.
func leaveSafeMode() {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, safeService, registry.QUERY_VALUE)
	if err != nil {
		return
	}
	k.Close()
	if err := run("bcdedit.exe", "/deletevalue", "{current}", "safeboot"); err != nil {
		log.Printf("Normalstart: %v", err)
		if safeBooted() {
			return // Merker behalten und beim nächsten Mal wieder versuchen
		}
	}
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, runOnce, registry.SET_VALUE); err == nil {
		k.DeleteValue(runOnceName)
		k.Close()
	}
	if err := registry.DeleteKey(registry.LOCAL_MACHINE, safeService); err != nil {
		log.Printf("Normalstart: %v", err)
	}
	log.Print("Der nächste Start ist wieder ein normaler")
}

// endKey: Strg + Alt + Umschalt + Ende beendet jede Fernsteuerung, auch wenn die App nicht läuft.
var hotkey struct {
	mu   sync.Mutex
	stop chan struct{}
}

func endKey(on bool, f func()) {
	hotkey.mu.Lock()
	defer hotkey.mu.Unlock()
	if on == (hotkey.stop != nil) {
		return
	}
	if !on {
		close(hotkey.stop)
		hotkey.stop = nil
		return
	}
	stop := make(chan struct{})
	hotkey.stop = stop
	go func() {
		runtime.LockOSThread() // Thread wird am Ende verworfen
		name, _ := windows.UTF16PtrFromString("Default")
		if desk, _, _ := pOpenDesktop.Call(uintptr(unsafe.Pointer(name)), 0, 0, 0x10000000); desk != 0 {
			pSetThreadDesktop.Call(desk)
		}
		if ok, _, err := pRegHotKey.Call(0, 1, 1|2|4|0x4000, 0x23); ok == 0 {
			log.Printf("Taste zum Beenden: %v", err)
			return
		}
		defer pUnregHotKey.Call(0, 1)
		msg := new([48]byte)
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
			}
			for {
				if ok, _, _ := pPeekMessage.Call(uintptr(unsafe.Pointer(msg)), 0, 0, 0, 1); ok == 0 {
					break
				}
				if *(*uint32)(unsafe.Pointer(&msg[8])) == 0x0312 {
					log.Print("Sitzungen per Taste beendet")
					go f()
				}
			}
		}
	}()
}
