//go:build windows && !mini

package main

import (
	"os/exec"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func bootEntry(t *testing.T) string {
	b, err := exec.Command("bcdedit.exe", "/enum", "{current}").CombinedOutput()
	if err != nil {
		t.Skipf("bcdedit: %v %s", err, b)
	}
	return strings.ToLower(string(b))
}

// Schaltet den abgesicherten Modus nur ein und gleich wieder aus, ohne Neustart.
func TestWindowsSafeMode(t *testing.T) {
	if !windows.GetCurrentProcessToken().IsElevated() {
		t.Skip("braucht Administratorrechte")
	}
	if strings.Contains(bootEntry(t), "safeboot") {
		t.Skip("PC ist schon auf abgesichert gestellt")
	}
	t.Logf("BitLocker aktiv: %v", bitlocker())
	defer leaveSafeMode()
	if err := enterSafeMode(); err != nil {
		t.Fatal(err)
	}
	if e := bootEntry(t); !strings.Contains(e, "safeboot") {
		t.Fatal(e)
	}
	leaveSafeMode()
	if e := bootEntry(t); strings.Contains(e, "safeboot") {
		t.Fatal(e)
	}
	if _, err := registry.OpenKey(registry.LOCAL_MACHINE, safeService, registry.QUERY_VALUE); err == nil {
		t.Fatal("Eintrag bleibt zurück")
	}
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, runOnce, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		if _, _, err := k.GetStringValue(runOnceName); err == nil {
			t.Fatal("RunOnce bleibt zurück")
		}
	}
}

func TestWindowsEndKey(t *testing.T) {
	hit := make(chan bool, 4)
	endKey(false, nil) // andere Tests lassen sie belegt
	time.Sleep(300 * time.Millisecond)
	endKey(true, func() { hit <- true })
	time.Sleep(500 * time.Millisecond)
	press := func() {
		for _, k := range []uint16{0x11, 0x12, 0x10, 0x23} {
			send(keyEv(keyIn{Vk: k}))
		}
		for _, k := range []uint16{0x23, 0x10, 0x12, 0x11} {
			send(keyEv(keyIn{Vk: k, Flags: 2}))
		}
	}
	press()
	select {
	case <-hit:
	case <-time.After(3 * time.Second):
		t.Fatal("Strg+Alt+Umschalt+Ende kommt nicht an")
	}
	endKey(false, nil)
	time.Sleep(300 * time.Millisecond)
	press()
	select {
	case <-hit:
		t.Fatal("Taste bleibt nach dem Trennen belegt")
	case <-time.After(700 * time.Millisecond):
	}
}
