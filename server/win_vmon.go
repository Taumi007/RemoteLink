//go:build windows && !mini

package main

// Virtueller Monitor über den freien Treiber „Virtual Display Driver“ (MIT). Er wird nur auf ausdrücklichen
// Wunsch installiert, bleibt sonst als Gerät ausgeschaltet und bekommt seine Auflösungen aus einer Datei.

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	vddURL = "https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/26.12.3/VirtualDisplayDriver-"
	vddHW  = `Root\MttVDD`
	vddKey = `SOFTWARE\MikeTheTech\VirtualDisplayDriver`
)

var (
	vddSum = map[string]string{
		"amd64": "9238068c6288e05445381e7bfb111d71e1a554d44f5f9293d5156d181c83c066",
		"arm64": "7cab01391c58219fd37d04d01114a1f9b55241c321b3b0b074ffbaa3868c2274",
	}
	classDisplay   = guid("4D36E968-E325-11CE-BFC1-08002BE10318")
	pUpdateDriver  = windows.NewLazySystemDLL("newdev.dll").NewProc("UpdateDriverForPlugAndPlayDevicesW")
	cfgmgr         = windows.NewLazySystemDLL("cfgmgr32.dll")
	pEnableDev     = cfgmgr.NewProc("CM_Enable_DevNode")
	pDisableDev    = cfgmgr.NewProc("CM_Disable_DevNode")
	pEnumDisplayDv = user32.NewProc("EnumDisplayDevicesW")
)

func vddDir() string { return filepath.Join(os.Getenv("ProgramData"), "RemoteLink Monitor") }

// vddPath: Hier liest der Treiber seine Einstellungen. Hat ihn jemand selbst eingerichtet, bleibt er unberührt.
func vddPath() string {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, vddKey, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	s, _, _ := k.GetStringValue("VDDPATH")
	return s
}

// vddDevice ruft f mit dem Gerät auf. false: nicht vorhanden.
func vddDevice(f func(windows.DevInfo, *windows.DevInfoData)) bool {
	l, err := windows.SetupDiGetClassDevsEx(classDisplay, "", 0, 0, 0, "")
	if err != nil {
		return false
	}
	defer l.Close()
	for i := 0; ; i++ {
		d, err := l.EnumDeviceInfo(i)
		if err != nil {
			if err == windows.ERROR_NO_MORE_ITEMS {
				return false
			}
			continue
		}
		v, _ := l.DeviceRegistryProperty(d, windows.SPDRP_HARDWAREID)
		ids, _ := v.([]string)
		for _, id := range ids {
			if strings.EqualFold(id, vddHW) {
				if f != nil {
					f(l, d)
				}
				return true
			}
		}
	}
}

// vmonState: "" = gibt es hier nicht, none = Treiber fehlt, other = von jemand anderem eingerichtet, off oder on
func vmonState() string {
	if v := windows.RtlGetVersion(); v.BuildNumber < 18362 || vddSum[runtime.GOARCH] == "" {
		return ""
	}
	var st, problem uint32
	if !vddDevice(func(_ windows.DevInfo, d *windows.DevInfoData) {
		windows.CM_Get_DevNode_Status(&st, &problem, d.DevInst, 0)
	}) {
		return "none"
	}
	if !strings.EqualFold(vddPath(), vddDir()) {
		return "other"
	}
	if st&8 != 0 { // DN_STARTED
		return "on"
	}
	return "off"
}

func vddEnable(on bool) (err error) {
	found := vddDevice(func(_ windows.DevInfo, d *windows.DevInfoData) {
		p, flag := pEnableDev, uintptr(0)
		if !on {
			p, flag = pDisableDev, 8 // auch nach einem Neustart
		}
		r, _, _ := p.Call(uintptr(d.DevInst), flag)
		// 0x17: Ein Programm benutzt den Monitor gerade noch. Meist ist das gleich vorbei, sonst ohne Nachfrage abschalten (1)
		for i := 0; r == 0x17 && i < 20; i++ {
			time.Sleep(200 * time.Millisecond)
			if i == 10 && !on {
				flag |= 1
			}
			if r, _, _ = p.Call(uintptr(d.DevInst), flag); r == 0 {
				log.Printf("Virtueller Monitor: war noch in Benutzung, umgeschaltet beim %d. Versuch", i+2)
			}
		}
		if r != 0 {
			if err = fmt.Errorf("Gerät umschalten: %d", r); r == 0x33 {
				err = errors.New("dafür muss der RemoteLink-Server als Dienst laufen")
			}
		}
	})
	if !found {
		return errors.New("Der Treiber für den virtuellen Monitor fehlt.")
	}
	return err
}

// vddName ist der Anzeigename des virtuellen Monitors, z. B. \\.\DISPLAY5; on: gehört schon zum Desktop
func vddName() (id string, on bool) {
	type dev struct {
		size      uint32
		name      [32]uint16
		text      [128]uint16
		flags     uint32
		hwid, key [128]uint16
	}
	for i := uintptr(0); i < 64; i++ {
		var d dev
		d.size = uint32(unsafe.Sizeof(d))
		if r, _, _ := pEnumDisplayDv.Call(0, i, uintptr(unsafe.Pointer(&d)), 0); r == 0 {
			break
		}
		if strings.HasPrefix(strings.ToLower(windows.UTF16ToString(d.hwid[:])), strings.ToLower(vddHW)) {
			if id = windows.UTF16ToString(d.name[:]); d.flags&1 != 0 {
				return id, true
			}
		}
	}
	return id, false
}

// activePaths fragt die gerade benutzten Ausgaben ab.
func activePaths() ([]dispPath, []dispModeInfo, error) {
	for try := 0; ; try++ {
		var np, nm uint32
		if r, _, _ := pGetPathSizes.Call(2, uintptr(unsafe.Pointer(&np)), uintptr(unsafe.Pointer(&nm))); r != 0 {
			return nil, nil, fmt.Errorf("GetDisplayConfigBufferSizes %d", r)
		}
		if np == 0 || nm == 0 {
			return nil, nil, nil
		}
		ps, ms := make([]dispPath, np), make([]dispModeInfo, nm)
		r, _, _ := pQueryDisplay.Call(2, uintptr(unsafe.Pointer(&np)), uintptr(unsafe.Pointer(&ps[0])), uintptr(unsafe.Pointer(&nm)), uintptr(unsafe.Pointer(&ms[0])), 0)
		if r == 0 {
			return ps[:np], ms[:nm], nil
		}
		if r != 122 || try > 3 { // gerade umgestellt
			return nil, nil, fmt.Errorf("QueryDisplayConfig %d", r)
		}
	}
}

func pathSource(p dispPath) string {
	n := dispName{Type: 1, Adapter: p.SrcAdapter, ID: p.SrcID}
	n.Size = uint32(unsafe.Sizeof(n))
	pDisplayInfo.Call(uintptr(unsafe.Pointer(&n)))
	return windows.UTF16ToString(n.Name[:])
}

// realMonitor: Ist ein echter Monitor an? Ohne einen tut Windows so, als hinge ein namenloser dran.
func realMonitor() bool {
	ps, _, err := activePaths()
	if err != nil {
		return true // im Zweifel nichts umstellen
	}
	v, _ := vddName()
	for _, p := range ps {
		var n struct {
			Type, Size uint32
			Adapter    [2]uint32
			ID         uint32
			Flags      uint32
			Tech       uint32
			Mfg, Prod  uint16
			Conn       uint32
			Name       [64]uint16
			Path       [128]uint16
		}
		n.Type, n.Size, n.Adapter, n.ID = 2, uint32(unsafe.Sizeof(n)), p.DstAdapter, p.DstID
		if r, _, _ := pDisplayInfo.Call(uintptr(unsafe.Pointer(&n))); r != 0 {
			continue
		}
		path := strings.ToLower(windows.UTF16ToString(n.Path[:]))
		if p.Available != 0 && n.Flags&4 != 0 && path != "" && !strings.Contains(path, "default_monitor") && (v == "" || pathSource(p) != v) {
			return true
		}
	}
	return false
}

// soloDisplay lässt nur Monitor id an. Windows merkt sich das nicht.
func soloDisplay(id string) error {
	ps, ms, err := activePaths()
	if err != nil {
		return err
	}
	for _, p := range ps {
		if pathSource(p) != id || int(p.SrcMode) >= len(ms) || int(p.DstMode) >= len(ms) {
			continue
		}
		if len(ps) == 1 {
			return nil
		}
		m := []dispModeInfo{ms[p.SrcMode], ms[p.DstMode]}
		m[0].X, m[0].Y = 0, 0
		p.SrcMode, p.DstMode = 0, 1
		if r, _, _ := pSetDisplay.Call(1, uintptr(unsafe.Pointer(&p)), 2, uintptr(unsafe.Pointer(&m[0])), 0x20|0x80|0x400); r != 0 {
			return fmt.Errorf("SetDisplayConfig %d", r)
		}
		return nil
	}
	return fmt.Errorf("Monitor %q nicht gefunden", id)
}

// vmonModes: je Auflösung der echten Monitore 60 Hz, die höchste Bildrate und die gerade benutzte
func vmonModes() (out []dispMode) {
	v, _ := vddName()
	for _, mon := range listMonitors() {
		if mon.ID == v {
			continue
		}
		if c, err := currentMode(mon.ID); err == nil {
			out = append(out, c)
		}
		top := map[[2]int]int{}
		var keys [][2]int
		for _, m := range listModes(mon.ID) {
			if k := [2]int{m.W, m.H}; m.W >= 800 && m.H >= 600 {
				if top[k] == 0 {
					keys = append(keys, k)
				}
				top[k] = max(top[k], m.Hz)
			}
		}
		for i := len(keys) - 1; i >= 0; i-- { // die großen zuerst
			k := keys[i]
			out = append(out, dispMode{k[0], k[1], min(top[k], 240)}, dispMode{k[0], k[1], 60})
		}
	}
	return
}

var vmonSeen []dispMode // die echten sind schon aus, wenn sich nur die Auflösung ändert

// vmonAlone schaltet andere Monitore wieder ab. fixed: es war einer an
func vmonAlone(m dispMode) (fixed bool, err error) {
	id, on := vddName()
	if !on {
		return false, nil
	}
	ps, _, err := activePaths()
	if err != nil || len(ps) < 2 {
		return false, nil
	}
	if err = onDesktop(func() error { return soloDisplay(id) }); err != nil {
		return false, err
	}
	if c, e := currentMode(id); e != nil || c.Hz != vmonFast(m).Hz {
		setMode(id, vmonFast(m))
	}
	return true, nil
}

func vmonOn(m dispMode) error {
	switch vmonState() {
	case "":
		return errors.New("Ein virtueller Monitor braucht Windows 10 ab Version 1903.")
	case "none":
		return errors.New("Der Treiber für den virtuellen Monitor fehlt.")
	case "other":
		return errors.New("Der Treiber für virtuelle Monitore ist dort schon von einem anderen Programm eingerichtet. RemoteLink lässt ihn in Ruhe; schalte ihn dort selbst ein.")
	case "off":
		vmonSeen = vmonModes()
	case "on": // neue Auflösung: er liest sie beim Einschalten
		if err := vddEnable(false); err != nil {
			return err
		}
	}
	if err := os.WriteFile(filepath.Join(vddDir(), "vdd_settings.xml"), []byte(vmonConfig(m, vmonSeen...)), 0o644); err != nil {
		return err
	}
	if err := vddEnable(true); err != nil {
		return err
	}
	id, on := "", false
	for end := time.Now().Add(12 * time.Second); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
		if id, on = vddName(); on {
			break
		}
		if id != "" && time.Until(end) < 9*time.Second { // Windows hat ihn nicht selbst dazugenommen
			onDesktop(func() error { pSetDisplay.Call(0, 0, 0, 0, 0x80|0x4); return nil })
		}
	}
	if !on {
		return errors.New("Der virtuelle Monitor ist dort nicht erschienen.")
	}
	err := onDesktop(func() error { return soloDisplay(id) })
	if err != nil {
		return err
	}
	for i := 0; ; i++ { // kurz nach dem Einschalten kennt Windows die Auflösungen noch nicht alle
		if err = setMode(id, vmonFast(m)); err != nil && i > 4 {
			if err = setMode(id, m); err != nil {
				err = setMode(id, dispMode{m.W, m.H, 60})
			}
		}
		if err == nil || i > 8 {
			return err
		}
		time.Sleep(300 * time.Millisecond)
	}
}

func vmonOff() error {
	if s := vmonState(); s != "on" {
		return nil
	}
	err := vddEnable(false)
	time.Sleep(300 * time.Millisecond)
	resetModes()
	return err
}

// trustSigner nimmt den Unterzeichner des Katalogs in die Liste vertrauter Treiberhersteller auf; sonst fragt
// Windows in einem Fenster nach, das beim Dienst niemand sieht. undo nimmt ihn wieder heraus.
func trustSigner(cat string) (undo func(), err error) {
	n, _ := windows.UTF16PtrFromString(cat)
	var from windows.Handle
	if err = windows.CryptQueryObject(windows.CERT_QUERY_OBJECT_FILE, unsafe.Pointer(n), windows.CERT_QUERY_CONTENT_FLAG_PKCS7_SIGNED, windows.CERT_QUERY_FORMAT_FLAG_ALL, 0, nil, nil, nil, &from, nil, nil); err != nil {
		return nil, err
	}
	defer windows.CertCloseStore(from, 0)
	name, _ := windows.UTF16PtrFromString("TrustedPublisher")
	to, err := windows.CertOpenStore(windows.CERT_STORE_PROV_SYSTEM, 0, 0, windows.CERT_SYSTEM_STORE_LOCAL_MACHINE, uintptr(unsafe.Pointer(name)))
	if err != nil {
		return nil, err
	}
	var added []*windows.CertContext
	undo = func() {
		for _, c := range added {
			windows.CertDeleteCertificateFromStore(c)
		}
		windows.CertCloseStore(to, 0)
	}
	found := false
	for c, _ := windows.CertEnumCertificatesInStore(from, nil); c != nil; c, _ = windows.CertEnumCertificatesInStore(from, c) {
		var b [256]uint16
		windows.CertGetNameString(c, windows.CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, nil, &b[0], 256)
		if windows.UTF16ToString(b[:]) != "SignPath Foundation" {
			continue
		}
		found = true
		var x *windows.CertContext
		if err := windows.CertAddCertificateContextToStore(to, c, windows.CERT_STORE_ADD_NEW, &x); err == nil {
			added = append(added, x)
		}
	}
	if !found {
		undo()
		return nil, errors.New("Die Unterschrift des Treibers ist nicht die erwartete.")
	}
	return undo, nil
}

// installVmon lädt genau die eine geprüfte Fassung, installiert sie und lässt das Gerät ausgeschaltet zurück.
func installVmon() error {
	switch vmonState() {
	case "":
		return errors.New("Ein virtueller Monitor braucht Windows 10 ab Version 1903.")
	case "other":
		return errors.New("Der Treiber für virtuelle Monitore ist dort schon von einem anderen Programm eingerichtet.")
	case "on", "off":
		return nil
	}
	if p := vddPath(); p != "" && !strings.EqualFold(p, vddDir()) {
		return errors.New("Auf dem PC dort liegen noch Einstellungen eines anderen Programms für virtuelle Monitore. Es wurde nichts geändert.")
	}
	arch := map[string]string{"amd64": "x64", "arm64": "ARM64"}[runtime.GOARCH]
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	rq, _ := http.NewRequestWithContext(ctx, "GET", vddURL+arch+".Driver.Only.zip", nil)
	r, err := http.DefaultClient.Do(rq)
	if err != nil {
		return fmt.Errorf("Der Treiber konnte nicht geladen werden: %w", err)
	}
	defer r.Body.Close()
	data, err := io.ReadAll(io.LimitReader(r.Body, 16<<20))
	if err != nil || r.StatusCode != 200 {
		return fmt.Errorf("Der Treiber konnte nicht geladen werden (%d).", r.StatusCode)
	}
	if s := sha256.Sum256(data); hex.EncodeToString(s[:]) != vddSum[runtime.GOARCH] {
		return errors.New("Die Datei des Treibers ist nicht die erwartete. Es wurde nichts installiert.")
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	// Ordner, in den nur Administratoren schreiben; der Treiber selbst läuft als LocalService und liest darin
	dir := vddDir()
	os.RemoveAll(dir)
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;LS)(A;OICI;FRFX;;;BU)")
	if err != nil {
		return err
	}
	dn, _ := windows.UTF16PtrFromString(dir)
	if err := windows.CreateDirectory(dn, &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}); err != nil {
		return fmt.Errorf("Ordner anlegen: %w", err)
	}
	for _, n := range []string{"MttVDD.cat", "MttVDD.dll", "MttVDD.inf"} {
		f, err := z.Open(n)
		if err != nil {
			return err
		}
		b, err := io.ReadAll(f)
		f.Close()
		if err == nil {
			err = os.WriteFile(filepath.Join(dir, n), b, 0o644)
		}
		if err != nil {
			return err
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "vdd_settings.xml"), []byte(vmonConfig(dispMode{1920, 1080, 60})), 0o644); err != nil {
		return err
	}
	k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, vddKey, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("Dafür muss der RemoteLink-Server als Dienst laufen: %w", err)
	}
	err = k.SetStringValue("VDDPATH", dir)
	k.Close()
	if err != nil {
		return err
	}
	undo, err := trustSigner(filepath.Join(dir, "MttVDD.cat"))
	if err != nil {
		removeVmon()
		return fmt.Errorf("Treiber prüfen: %w", err)
	}
	err = vddCreate(filepath.Join(dir, "MttVDD.inf"))
	undo()
	if err != nil {
		removeVmon()
		return fmt.Errorf("Die Installation ist fehlgeschlagen: %w", err)
	}
	for i := 0; i < 50 && vmonState() != "on"; i++ {
		time.Sleep(200 * time.Millisecond)
	}
	if vmonState() != "on" {
		return errors.New("Der Treiber ist installiert, aber noch nicht aktiv. Bitte den PC neu starten.")
	}
	return vmonOff()
}

// vddCreate meldet das Gerät an und installiert den Treiber dafür.
func vddCreate(inf string) error {
	l, err := windows.SetupDiCreateDeviceInfoListEx(classDisplay, 0, "")
	if err != nil {
		return err
	}
	defer l.Close()
	d, err := l.CreateDeviceInfo("Display", classDisplay, "", 0, windows.DICD_GENERATE_ID)
	if err != nil {
		return err
	}
	hw16, _ := windows.UTF16FromString(vddHW)
	hw16 = append(hw16, 0) // Liste, endet mit zwei Nullen
	if err := l.SetDeviceRegistryProperty(d, windows.SPDRP_HARDWAREID, unsafe.Slice((*byte)(unsafe.Pointer(&hw16[0])), len(hw16)*2)); err != nil {
		return err
	}
	if err := l.CallClassInstaller(windows.DIF_REGISTERDEVICE, d); err != nil {
		return err
	}
	hw, _ := windows.UTF16PtrFromString(vddHW)
	in, _ := windows.UTF16PtrFromString(inf)
	var reboot int32
	if r, _, e := pUpdateDriver.Call(0, uintptr(unsafe.Pointer(hw)), uintptr(unsafe.Pointer(in)), 1|4, uintptr(unsafe.Pointer(&reboot))); r == 0 {
		return fmt.Errorf("%w (0x%08X)", e, uint32(e.(windows.Errno)))
	}
	return nil
}

// removeVmon entfernt Gerät, Treiber und Einstellungen wieder.
func removeVmon() {
	if p := vddPath(); !strings.EqualFold(p, vddDir()) {
		return
	}
	inf := ""
	vddDevice(func(l windows.DevInfo, d *windows.DevInfoData) {
		if h, err := l.OpenDevRegKey(d, windows.DICS_FLAG_GLOBAL, 0, windows.DIREG_DRV, windows.KEY_READ); err == nil {
			k := registry.Key(h)
			inf, _, _ = k.GetStringValue("InfPath")
			k.Close()
		}
		l.CallClassInstaller(windows.DIF_REMOVE, d)
	})
	if strings.HasPrefix(strings.ToLower(inf), "oem") {
		run("pnputil.exe", "/delete-driver", inf, "/uninstall")
	}
	registry.DeleteKey(registry.LOCAL_MACHINE, vddKey)
	os.RemoveAll(vddDir())
}
