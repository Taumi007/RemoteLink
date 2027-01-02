//go:build windows && !mini

package main

// NVIDIA-Karten takten auf dem ruhigen Desktop so weit herunter, dass ein einzelnes Bild ein Vielfaches der
// Zeit braucht. Der Treiber kennt dafür je Programm den „Energieverwaltungsmodus“. Hier bekommt ihn nur
// RemoteLink selbst, über NVIDIAs öffentliche Schnittstelle (NVAPI). Wer dort schon etwas eingestellt hat, behält es.

import (
	"encoding/binary"
	"fmt"
	"log"
	"path/filepath"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	nvProfileName = "RemoteLink"
	nvPowerID     = 0x1057EB71 // PREFERRED_PSTATE_ID
	nvPowerMax    = 1          // PREFERRED_PSTATE_PREFER_MAX
	nvStr         = 2048 * 2   // NvAPI_UnicodeString
)

func nvString(b []byte, s string) {
	for i, c := range windows.StringToUTF16(s) {
		if i*2+2 > nvStr {
			return
		}
		binary.LittleEndian.PutUint16(b[i*2:], c)
	}
}

func nvStruct(size, ver int) []byte {
	b := make([]byte, size)
	binary.LittleEndian.PutUint32(b, uint32(size|ver<<16))
	return b
}

// NVDRS_PROFILE_V1, NVDRS_APPLICATION_V1 und NVDRS_SETTING_V1
func nvProfile(name string) []byte {
	b := nvStruct(4+nvStr+4*4, 1)
	nvString(b[4:], name)
	return b
}
func nvApp(name string) []byte {
	b := nvStruct(4+4+3*nvStr, 1)
	nvString(b[8:], name)
	nvString(b[8+nvStr:], nvProfileName)
	return b
}
func nvSetting(id, val uint32) []byte {
	const union = 4 + 4096
	b := nvStruct(4+nvStr+5*4+2*union, 1)
	binary.LittleEndian.PutUint32(b[4+nvStr:], id)
	binary.LittleEndian.PutUint32(b[4+nvStr+5*4+union:], val)
	return b
}

// nvSession öffnet die Treibereinstellungen; ohne NVIDIA-Treiber passiert nichts.
func nvSession(f func(call func(id uint32, a ...uintptr) int32, s uintptr) error) error {
	dll := windows.NewLazySystemDLL("nvapi64.dll")
	if dll.Load() != nil {
		return nil
	}
	query := dll.NewProc("nvapi_QueryInterface")
	if err := query.Find(); err != nil {
		return err
	}
	call := func(id uint32, a ...uintptr) int32 {
		p, _, _ := query.Call(uintptr(id))
		if p == 0 {
			return -3 // gibt es in diesem Treiber nicht
		}
		r, _, _ := syscall.SyscallN(p, a...)
		return int32(r)
	}
	if r := call(0x0150E828); r != 0 { // Initialize
		return fmt.Errorf("NVAPI: %d", r)
	}
	defer call(0xD22BDD7E) // Unload
	var s uintptr
	if r := call(0x0694D52E, uintptr(unsafe.Pointer(&s))); r != 0 { // DRS_CreateSession
		return fmt.Errorf("Sitzung: %d", r)
	}
	defer call(0xDAD9CFF8, s)
	if r := call(0x375DBD6B, s); r != 0 { // DRS_LoadSettings
		return fmt.Errorf("Einstellungen lesen: %d", r)
	}
	return f(call, s)
}

var nvOnce sync.Once

// nvPower sorgt einmalig dafür, dass die Karte während der Übertragung nicht herunterschaltet.
// Muss vor dem ersten Gerät auf der Grafikkarte laufen: Der Treiber liest die Einstellung nur beim Start.
func nvPower() {
	nvOnce.Do(func() {
		if err := nvSession(func(call func(uint32, ...uintptr) int32, s uintptr) error {
			name := make([]byte, nvStr)
			nvString(name, nvProfileName)
			var p uintptr
			if call(0x7E4A9A0B, s, uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Pointer(&p))) == 0 {
				return nil // schon eingerichtet
			}
			exe := filepath.Join(progDir(), "remotelink-server.exe")
			path, app := make([]byte, nvStr), nvApp("")
			nvString(path, exe)
			if call(0xEEE566B2, s, uintptr(unsafe.Pointer(&path[0])), uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&app[0]))) == 0 {
				return nil // von Hand eingerichtet
			}
			b := nvProfile(nvProfileName)
			if r := call(0xCC176068, s, uintptr(unsafe.Pointer(&b[0])), uintptr(unsafe.Pointer(&p))); r != 0 {
				return fmt.Errorf("Profil: %d", r)
			}
			a := nvApp("remotelink-server.exe")
			if r := call(0x4347A9DE, s, p, uintptr(unsafe.Pointer(&a[0]))); r != 0 {
				return fmt.Errorf("Programm: %d", r)
			}
			v := nvSetting(nvPowerID, nvPowerMax)
			if r := call(0x577DD202, s, p, uintptr(unsafe.Pointer(&v[0]))); r != 0 {
				return fmt.Errorf("Energiemodus: %d", r)
			}
			if r := call(0xFCBC7E14, s); r != 0 {
				return fmt.Errorf("speichern: %d", r)
			}
			log.Print("NVIDIA: volle Leistung während der Übertragung eingestellt")
			return nil
		}); err != nil {
			log.Printf("NVIDIA-Energiemodus: %v", err)
		}
	})
}

// removeNvPower nimmt das Profil beim Entfernen des Servers wieder heraus.
func removeNvPower() {
	nvSession(func(call func(uint32, ...uintptr) int32, s uintptr) error {
		name := make([]byte, nvStr)
		nvString(name, nvProfileName)
		var p uintptr
		if call(0x7E4A9A0B, s, uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Pointer(&p))) == 0 && call(0x17093206, s, p) == 0 {
			call(0xFCBC7E14, s)
		}
		return nil
	})
}
