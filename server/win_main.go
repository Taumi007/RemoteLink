//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const (
	svcName  = "RemoteLink"
	sasEvent = `Global\RemoteLinkSAS`
	fwRule   = "RemoteLink"
)

var (
	sasDLL       = windows.NewLazySystemDLL("sas.dll")
	pSendSAS     = sasDLL.NewProc("SendSAS")
	pSendMsg     = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSSendMessageW")
	pLockWS      = user32.NewProc("LockWorkStation")
	pImpersonate = advapi32.NewProc("ImpersonateLoggedOnUser")
	asAgent      bool
)

func isService() bool { return asAgent }

func dataDir() string { return filepath.Join(os.Getenv("ProgramData"), "RemoteLink") }
func progDir() string { return filepath.Join(os.Getenv("ProgramFiles"), "RemoteLink Server") }

func openLog(path string) {
	if st, err := os.Stat(path); err == nil && st.Size() > 2<<20 {
		os.Rename(path, path+".alt")
	}
	if f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		log.SetOutput(f)
	}
}

func main() {
	// Immer echte Bildpunkte: PER_MONITOR_AWARE_V2, unter Windows 7 die ältere Variante
	if pSetDpiCtx.Find() == nil {
		pSetDpiCtx.Call(^uintptr(3))
	} else {
		pSetDpiAware.Call()
	}
	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	var err error
	switch cmd {
	case "service":
		openLog(filepath.Join(dataDir(), "dienst.log"))
		go leaveSafeMode()
		err = svc.Run(svcName, &service{})
	case "agent":
		asAgent = true
		openLog(filepath.Join(dataDir(), "server.log"))
		if mini { // Musik und andere Programme auf dem alten PC haben Vorrang
			windows.SetPriorityClass(windows.CurrentProcess(), windows.BELOW_NORMAL_PRIORITY_CLASS)
		}
		cleanUpdate()
		go unmuteAfterCrash()
		restoreDisplay()
		restoreVmon()
		err = runServer(filepath.Join(dataDir(), "server.json"))
	case "spielton":
		err = runGameAudio(os.Args[2:])
	case "run":
		err = runServer(os.Args[2])
	case "selfupdate":
		openLog(filepath.Join(dataDir(), "update.log"))
		err = applyUpdate()
	case "install", "uninstall":
		if cmd == "install" {
			err = install(os.Args[2])
		} else {
			err = uninstall()
		}
		// Ergebnis für die Oberfläche hinterlegen (dieses Programm hat kein Fenster)
		if len(os.Args) > 3 {
			msg := "ok"
			if err != nil {
				msg = err.Error()
			}
			os.WriteFile(os.Args[3], []byte(msg), 0o600)
		}
	default:
		err = setup()
	}
	if err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func runServer(cfgPath string) error {
	cfg, err := loadConfig(cfgPath)
	if err != nil {
		return err
	}
	return serve(cfg)
}

// ---- Dienst: startet den eigentlichen Server in der sichtbaren Sitzung ----
// Ein Windows-Dienst selbst sieht keinen Bildschirm. Deshalb läuft der Server als
// SYSTEM in der Konsolensitzung, und der Dienst überwacht ihn. So funktionieren auch
// Anmeldebildschirm, Sperrbildschirm und UAC-Abfragen.

type service struct{}

func (*service) Execute(_ []string, r <-chan svc.ChangeRequest, st chan<- svc.Status) (bool, uint32) {
	st <- svc.Status{State: svc.StartPending}
	var ev windows.Handle
	if n, err := windows.UTF16PtrFromString(sasEvent); err == nil {
		ev, _ = windows.CreateEvent(nil, 0, 0, n)
	}
	st <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	var proc windows.Handle
	var sess uint32
	kill := func() {
		if proc != 0 {
			windows.TerminateProcess(proc, 0)
			windows.WaitForSingleObject(proc, 3000)
			windows.CloseHandle(proc)
			proc = 0
		}
	}
	defer kill()
	var next time.Time
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case c := <-r:
			switch c.Cmd {
			case svc.Interrogate:
				st <- c.CurrentStatus
			case svc.Stop, svc.Shutdown:
				st <- svc.Status{State: svc.StopPending}
				return false, 0
			}
		case <-tick.C:
			if ev != 0 {
				if w, _ := windows.WaitForSingleObject(ev, 0); w == windows.WAIT_OBJECT_0 && pSendSAS.Find() == nil {
					pSendSAS.Call(0)
				}
			}
			cur := windows.WTSGetActiveConsoleSessionId()
			if proc != 0 {
				if w, _ := windows.WaitForSingleObject(proc, 0); w == windows.WAIT_OBJECT_0 {
					log.Print("Server wurde beendet, starte neu")
					windows.CloseHandle(proc)
					proc = 0
					next = time.Now().Add(2 * time.Second)
				} else if cur != sess {
					log.Printf("Sitzung gewechselt: %d -> %d", sess, cur)
					kill()
				}
			}
			if proc == 0 && cur != 0xFFFFFFFF && time.Now().After(next) {
				h, err := startAgent(cur)
				if err != nil {
					log.Printf("Start in Sitzung %d: %v", cur, err)
					next = time.Now().Add(3 * time.Second)
				} else {
					proc, sess = h, cur
				}
			}
		}
	}
}

func startAgent(session uint32) (windows.Handle, error) {
	var t, dup windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ALL_ACCESS, &t); err != nil {
		return 0, err
	}
	defer t.Close()
	if err := windows.DuplicateTokenEx(t, windows.MAXIMUM_ALLOWED, nil, windows.SecurityImpersonation, windows.TokenPrimary, &dup); err != nil {
		return 0, err
	}
	defer dup.Close()
	if err := windows.SetTokenInformation(dup, windows.TokenSessionId, (*byte)(unsafe.Pointer(&session)), 4); err != nil {
		return 0, err
	}
	// Wie eine Bedienungshilfe (UIAccess): Nur so liegt das schwarze Fenster beim Ausblenden auch über
	// Startmenü, Suche und Benachrichtigungen
	on := uint32(1)
	if err := windows.SetTokenInformation(dup, windows.TokenUIAccess, (*byte)(unsafe.Pointer(&on)), 4); err != nil {
		log.Printf("UIAccess: %v", err)
	}
	exe, err := os.Executable()
	if err != nil {
		return 0, err
	}
	cl, _ := windows.UTF16PtrFromString(windows.EscapeArg(exe) + " agent")
	app, _ := windows.UTF16PtrFromString(exe)
	desk, _ := windows.UTF16PtrFromString(`winsta0\default`)
	si := windows.StartupInfo{Desktop: desk}
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	if err := windows.CreateProcessAsUser(dup, app, cl, nil, nil, false, windows.CREATE_NO_WINDOW, nil, nil, &si, &pi); err != nil {
		return 0, err
	}
	windows.CloseHandle(pi.Thread)
	return pi.Process, nil
}

func sendSAS() error {
	if !asAgent {
		return errors.New("Strg+Alt+Entf geht nur, wenn der Server als Dienst eingerichtet ist.")
	}
	n, _ := windows.UTF16PtrFromString(sasEvent)
	h, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, n)
	if err != nil {
		return errors.New("Strg+Alt+Entf konnte nicht ausgelöst werden.")
	}
	defer windows.CloseHandle(h)
	return windows.SetEvent(h)
}

// askUser zeigt eine Ja/Nein-Frage in der sichtbaren Sitzung; ohne Antwort gilt Nein.
func askUser(title, text string, timeout time.Duration) bool {
	t, err1 := windows.UTF16FromString(title)
	m, err2 := windows.UTF16FromString(text)
	if err1 != nil || err2 != nil {
		return false
	}
	var resp uint32
	// JA/NEIN, Fragezeichen, Vorgabe NEIN, im Vordergrund
	ok, _, err := pSendMsg.Call(0, uintptr(windows.WTSGetActiveConsoleSessionId()), uintptr(unsafe.Pointer(&t[0])), uintptr((len(t)-1)*2),
		uintptr(unsafe.Pointer(&m[0])), uintptr((len(m)-1)*2), 0x4|0x20|0x100|0x10000|0x40000, uintptr(timeout/time.Second), uintptr(unsafe.Pointer(&resp)), 1)
	if ok == 0 {
		log.Printf("Rückfrage: %v", err)
	}
	return ok != 0 && resp == 6
}

func lockWorkstation() { pLockWS.Call() }

// ---- Dateizugriff mit Benutzerrechten ----

func userToken() (windows.Token, error) {
	var t windows.Token
	err := windows.WTSQueryUserToken(windows.WTSGetActiveConsoleSessionId(), &t)
	return t, err
}

func impersonateUser() (func() error, error) {
	if !asAgent {
		return func() error { return nil }, nil
	}
	t, err := userToken()
	if err != nil {
		return nil, errors.New("Am Ziel-PC ist gerade niemand angemeldet. Bitte zuerst anmelden.")
	}
	defer t.Close()
	if ok, _, e := pImpersonate.Call(uintptr(t)); ok == 0 {
		return nil, e
	}
	return windows.RevertToSelf, nil
}

func places() []fileEntry {
	var t windows.Token
	if asAgent {
		if windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY|windows.TOKEN_IMPERSONATE|windows.TOKEN_DUPLICATE, true, &t) != nil {
			return nil
		}
		defer t.Close()
	}
	var out []fileEntry
	for _, k := range []struct {
		n  string
		id *windows.KNOWNFOLDERID
	}{{"Desktop", windows.FOLDERID_Desktop}, {"Dokumente", windows.FOLDERID_Documents}, {"Downloads", windows.FOLDERID_Downloads}, {"Bilder", windows.FOLDERID_Pictures}} {
		if p, err := t.KnownFolderPath(k.id, 0); err == nil {
			out = append(out, fileEntry{Name: k.n, Path: p, Dir: true})
		}
	}
	return out
}

func drives() []fileEntry {
	m, _ := windows.GetLogicalDrives()
	var out []fileEntry
	for i := 0; i < 26; i++ {
		if m&(1<<i) != 0 {
			p := string(rune('A'+i)) + `:\`
			out = append(out, fileEntry{Name: p[:2], Path: p, Dir: true})
		}
	}
	return out
}

func hidden(st fs.FileInfo) bool {
	if d, ok := st.Sys().(*syscall.Win32FileAttributeData); ok {
		return d.FileAttributes&(windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM) != 0
	}
	return false
}

// ---- Einrichtung ----

func run(name string, args ...string) error {
	c := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", name), args...)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	out, err := c.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s: %v %s", name, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func stopService(m *mgr.Mgr) (*mgr.Service, error) {
	s, err := m.OpenService(svcName)
	if err != nil {
		return nil, err
	}
	s.Control(svc.Stop)
	for i := 0; i < 50; i++ {
		if q, err := s.Query(); err != nil || q.State == svc.Stopped {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	return s, nil
}

func running(m *mgr.Mgr, name string) bool {
	s, err := m.OpenService(name)
	if err != nil {
		return false
	}
	defer s.Close()
	q, err := s.Query()
	return err == nil && q.State == svc.Running
}

func install(cfgPath string) error {
	// "-" = Aktualisierung mit vorhandenem Passwort
	src := cfgPath
	if cfgPath == "-" {
		src = filepath.Join(dataDir(), "server.json")
	}
	raw, err := os.ReadFile(src)
	if cfgPath != "-" {
		os.Remove(cfgPath)
	}
	if err != nil {
		return err
	}
	if cfgPath != "-" {
		if raw, err = mergeConfig(raw); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(dataDir(), 0o755); err != nil {
		return err
	}
	// Der Ordner enthält den Passwort-Nachweis: nur SYSTEM und Administratoren.
	if err := run("icacls.exe", dataDir(), "/setowner", "*S-1-5-32-544"); err != nil {
		log.Print(err)
	}
	if err := run("icacls.exe", dataDir(), "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"); err != nil {
		return err
	}
	cp := filepath.Join(dataDir(), "server.json")
	if err := os.WriteFile(cp+".neu", raw, 0o600); err != nil {
		return err
	}
	cfg, err := loadConfig(cp + ".neu")
	if err != nil {
		os.Remove(cp + ".neu")
		return err
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("Administratorrechte fehlen: %w", err)
	}
	defer m.Disconnect()
	s, _ := stopService(m)
	if err := os.Rename(cp+".neu", cp); err != nil {
		return err
	}
	if err := os.MkdirAll(progDir(), 0o755); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	dst := filepath.Join(progDir(), "remotelink-server.exe")
	if !strings.EqualFold(self, dst) {
		for i := 0; ; i++ {
			if err = copyFile(self, dst); err == nil {
				break
			}
			if i == 20 {
				return err
			}
			time.Sleep(250 * time.Millisecond)
		}
	}
	if s == nil {
		s, err = m.CreateService(svcName, dst, mgr.Config{DisplayName: "RemoteLink", StartType: mgr.StartAutomatic,
			Description: "Erlaubt die Fernsteuerung dieses PCs im lokalen Netz oder über VPN."}, "service")
		if err != nil {
			return err
		}
	}
	defer s.Close()
	s.SetRecoveryActions([]mgr.RecoveryAction{{Type: mgr.ServiceRestart, Delay: 3 * time.Second}, {Type: mgr.ServiceRestart, Delay: 10 * time.Second}, {Type: mgr.ServiceRestart, Delay: 60 * time.Second}}, 86400)
	run("netsh.exe", "advfirewall", "firewall", "delete", "rule", "name="+fwRule)
	nets := "remoteip=LocalSubnet,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fc00::/7,fe80::/10"
	for _, p := range []string{"TCP", "UDP"} {
		if err := run("netsh.exe", "advfirewall", "firewall", "add", "rule", "name="+fwRule, "dir=in", "action=allow",
			"program="+dst, "protocol="+p, fmt.Sprintf("localport=%d", cfg.Port), "profile=any", nets); err != nil {
			if !running(m, "MpsSvc") { // Windows-Firewall ist abgeschaltet
				log.Print(err)
				break
			}
			return fmt.Errorf("Firewall-Regel: %w", err)
		}
	}
	// Erlaubt dem Dienst, Strg+Alt+Entf auszulösen
	if k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System`, registry.QUERY_VALUE|registry.SET_VALUE); err == nil {
		if v, _, err := k.GetIntegerValue("SoftwareSASGeneration"); err != nil || v&1 == 0 {
			if k.SetDWordValue("SoftwareSASGeneration", uint32(v)|1) == nil {
				os.WriteFile(filepath.Join(dataDir(), "sas-gesetzt"), []byte(fmt.Sprint(v)), 0o600)
			}
		}
		k.Close()
	}
	return s.Start()
}

// mergeConfig ergänzt das gespeicherte Passwort, wenn nur Einstellungen geändert werden.
func mergeConfig(raw []byte) ([]byte, error) {
	n, o := map[string]json.RawMessage{}, map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &n); err != nil {
		return nil, err
	}
	if n["key"] != nil {
		return raw, nil
	}
	b, err := os.ReadFile(filepath.Join(dataDir(), "server.json"))
	if err != nil {
		return nil, errors.New("Bitte ein Passwort festlegen.")
	}
	if err := json.Unmarshal(b, &o); err != nil {
		return nil, err
	}
	for k, v := range n {
		o[k] = v
	}
	return json.Marshal(o)
}

func uninstall() error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("Administratorrechte fehlen: %w", err)
	}
	defer m.Disconnect()
	if s, err := stopService(m); err == nil {
		err = s.Delete()
		s.Close()
		if err != nil {
			return err
		}
	}
	run("netsh.exe", "advfirewall", "firewall", "delete", "rule", "name="+fwRule)
	removeVmon()
	removeNvPower()
	leaveSafeMode()
	if b, err := os.ReadFile(filepath.Join(dataDir(), "sas-gesetzt")); err == nil {
		if k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System`, registry.SET_VALUE); err == nil {
			if string(b) == "0" {
				k.DeleteValue("SoftwareSASGeneration")
			} else {
				k.SetDWordValue("SoftwareSASGeneration", 2)
			}
			k.Close()
		}
	}
	time.Sleep(500 * time.Millisecond)
	os.RemoveAll(dataDir())
	return os.RemoveAll(progDir())
}

func copyFile(a, b string) error {
	in, err := os.Open(a)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(b)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if e := out.Close(); err == nil {
		err = e
	}
	return err
}
