//go:build windows

package main

import (
	"bufio"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc/mgr"
)

func updateExe() string { return filepath.Join(dataDir(), "remotelink-update.exe") }
func cleanUpdate()      { os.Remove(updateExe()) }

const testSpeaker = false

var updateMu sync.Mutex

func fetch(url string, max int64) ([]byte, error) {
	c := &http.Client{Timeout: 4 * time.Minute}
	r, err := c.Get(url)
	var ce *tls.CertificateVerificationError
	if err != nil && errors.As(err, &ce) && ownRoots() != nil {
		// Alte Windows-Fassungen kennen die heutigen Zertifizierungsstellen oft nicht: mit eigener Liste prüfen
		c.Transport = &http.Transport{Proxy: http.ProxyFromEnvironment, TLSClientConfig: &tls.Config{RootCAs: ownRoots()}}
		r, err = c.Get(url)
	}
	if err != nil {
		log.Printf("Abruf: %v", err)
		return nil, errors.New("GitHub ist gerade nicht erreichbar.")
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return nil, fmt.Errorf("GitHub antwortet mit %d.", r.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(r.Body, max+1))
	if err == nil && int64(len(b)) > max {
		err = errors.New("Datei zu groß")
	}
	return b, err
}

// selfUpdate lädt die Version v und startet ihren Einbau. Läuft nur im Dienst (SYSTEM).
func selfUpdate(v string) error {
	if err := checkVersion(v); err != nil {
		return err
	}
	if !asAgent {
		return errors.New("Der Server läuft nicht als Dienst.")
	}
	if !updateMu.TryLock() {
		return errors.New("busy")
	}
	defer updateMu.Unlock()
	arch := "x64"
	if runtime.GOARCH == "arm64" {
		arch = "arm64"
	}
	name := "remotelink-server-" + arch + ".exe"
	if mini {
		name = miniName(v)
	}
	base := releaseURL + "v" + v + "/"
	sl, err := fetch(base+signedFile, 64<<10)
	if err != nil {
		return err
	}
	sv, list, err := signedList(sl)
	if err != nil {
		return err
	}
	if sv != v {
		return errors.New("Die Unterschrift gehört zu einer anderen Version.")
	}
	b, err := fetch(base+name, 100<<20)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(b)
	if want := checksum(list, name); want == "" || want != hex.EncodeToString(sum[:]) {
		return errors.New("Prüfsumme stimmt nicht.")
	}
	// Der Ordner gehört SYSTEM und den Administratoren; niemand sonst kann die Datei austauschen
	if err := os.WriteFile(updateExe(), b, 0o600); err != nil {
		return err
	}
	c := exec.Command(updateExe(), "selfupdate")
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW | windows.CREATE_NEW_PROCESS_GROUP}
	if err := c.Start(); err != nil {
		return err
	}
	log.Printf("Update auf %s wird eingebaut", v)
	return c.Process.Release()
}

// applyUpdate läuft im neuen Programm: einbauen, prüfen, bei Fehlern die alte Fassung zurückholen.
func applyUpdate() error {
	time.Sleep(time.Second) // Antwort an die App noch zustellen lassen
	dst := filepath.Join(progDir(), "remotelink-server.exe")
	old := dst + ".alt"
	if err := copyFile(dst, old); err != nil {
		return err
	}
	cfg, err := loadConfig(filepath.Join(dataDir(), "server.json"))
	if err != nil {
		return err
	}
	if err = install("-"); err == nil {
		if err = waitVersion(cfg.Port, 40*time.Second); err == nil {
			log.Printf("Update auf %s fertig", version)
			os.Remove(old)
			return nil
		}
	}
	log.Printf("Update fehlgeschlagen, alte Version kommt zurück: %v", err)
	m, e := mgr.Connect()
	if e != nil {
		return e
	}
	defer m.Disconnect()
	s, e := stopService(m)
	if e != nil {
		return e
	}
	defer s.Close()
	for i := 0; i < 20; i++ {
		if e = copyFile(old, dst); e == nil {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	if e != nil {
		return e
	}
	return s.Start()
}

func waitVersion(port int, d time.Duration) error {
	for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
		c, err := tls.DialWithDialer(&net.Dialer{Timeout: 2 * time.Second}, "tcp", fmt.Sprintf("127.0.0.1:%d", port), &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS13})
		if err != nil {
			continue
		}
		c.SetDeadline(time.Now().Add(3 * time.Second))
		b, err := (&frameConn{Conn: c, r: bufio.NewReader(c)}).readFrame(64 << 10)
		c.Close()
		var h struct {
			Version string `json:"version"`
		}
		if err == nil && json.Unmarshal(b, &h) == nil && h.Version == version {
			return nil
		}
	}
	return errors.New("Der neue Server antwortet nicht.")
}

// launchApp startet die App des angemeldeten Benutzers mit dessen Rechten unsichtbar als
// Videoquelle. Läuft sie schon, übernimmt das die laufende.
func launchApp(args ...string) error {
	if mini {
		return errors.New("Mini-Server")
	}
	if !asAgent {
		return errors.New("kein Dienst")
	}
	t, err := userToken()
	if err != nil {
		return errors.New("niemand angemeldet")
	}
	defer t.Close()
	dir, err := t.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return err
	}
	exe := filepath.Join(dir, "Programs", "RemoteLink", "RemoteLink.exe")
	var env *uint16
	if err := windows.CreateEnvironmentBlock(&env, t, false); err != nil {
		return err
	}
	defer windows.DestroyEnvironmentBlock(env)
	cl, _ := windows.UTF16PtrFromString(windows.ComposeCommandLine(append([]string{exe}, args...)))
	app, _ := windows.UTF16PtrFromString(exe)
	desk, _ := windows.UTF16PtrFromString(`winsta0\default`)
	wd, _ := windows.UTF16PtrFromString(filepath.Dir(exe))
	si := windows.StartupInfo{Desktop: desk}
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	if err := windows.CreateProcessAsUser(t, app, cl, nil, nil, false, windows.CREATE_UNICODE_ENVIRONMENT, env, wd, &si, &pi); err != nil {
		return fmt.Errorf("App RemoteLink ist hier nicht installiert (%v)", err)
	}
	windows.CloseHandle(pi.Thread)
	windows.CloseHandle(pi.Process)
	return nil
}
