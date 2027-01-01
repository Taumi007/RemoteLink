//go:build windows && !mini

package main

// Controller als Xbox-360-Controller über den Treiber ViGEmBus. Er gehört nicht zu Windows und wird nur
// auf ausdrücklichen Wunsch installiert (installPadDriver).

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sys/windows"
)

const (
	padURL = "https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe"
	padSum = "89220a7865076b342892f98865f3499fb7c4cfd673159e89d352c360fd014c6a"
)

var guidViGEm = guid("96E42B22-F5E9-42F8-B043-ED0F932F014F")

func padIO(fn, access uint32) uint32 { return 0x2A<<16 | access<<14 | (0x801+fn)<<2 }

var errNoPad = errors.New("treiber")

func padPath() string {
	l, err := windows.CM_Get_Device_Interface_List("", guidViGEm, 0)
	if err != nil {
		return ""
	}
	for _, p := range l {
		if p != "" {
			return p
		}
	}
	return ""
}
func padDriver() bool { return padPath() != "" }

type pads struct {
	mu     sync.Mutex
	h      windows.Handle
	on     [4]uint32 // Seriennummer, 0 = nicht angesteckt
	live   [4]atomic.Uint32
	rumble func(int, byte, byte)
	next   time.Time
	last   error // für den Test
	wg     sync.WaitGroup
}

func newPads(r func(int, byte, byte)) padHub { return &pads{rumble: r} }

var padSerial struct {
	sync.Mutex
	used [16]bool
}

func (p *pads) ioctl(code uint32, b []byte) error {
	ev, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(ev)
	o := &windows.Overlapped{HEvent: ev}
	var n uint32
	err = windows.DeviceIoControl(p.h, code, &b[0], uint32(len(b)), &b[0], uint32(len(b)), &n, o)
	if err == windows.ERROR_IO_PENDING || err == nil {
		err = windows.GetOverlappedResult(p.h, o, &n, true)
	}
	return err
}

func padMsg(size int, serial uint32) []byte {
	b := make([]byte, size)
	binary.LittleEndian.PutUint32(b, uint32(size))
	binary.LittleEndian.PutUint32(b[4:], serial)
	return b
}

func (p *pads) open() error {
	if p.h != 0 {
		return nil
	}
	path := padPath()
	if path == "" {
		return errNoPad
	}
	s, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	h, err := windows.CreateFile(s, windows.GENERIC_READ|windows.GENERIC_WRITE, 3, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		return fmt.Errorf("Treiber öffnen: %w", err)
	}
	p.h = h
	if err := p.ioctl(padIO(2, 2), padMsg(8, 1)); err != nil { // Version 1
		windows.CloseHandle(h)
		p.h = 0
		return fmt.Errorf("Treiberversion: %w", err)
	}
	return nil
}

func (p *pads) plug(n int) error {
	padSerial.Lock()
	defer padSerial.Unlock()
	var last error = errors.New("zu viele Controller")
	for i := range padSerial.used {
		if padSerial.used[i] {
			continue
		}
		serial := uint32(i + 1)
		b := padMsg(16, serial)
		binary.LittleEndian.PutUint16(b[12:], 0x045E)
		binary.LittleEndian.PutUint16(b[14:], 0x028E)
		if last = p.ioctl(padIO(0, 2), b); last != nil {
			continue // Nummer gehört einem anderen Programm
		}
		p.ioctl(padIO(3, 2), padMsg(8, serial))
		padSerial.used[i], p.on[n] = true, serial
		p.live[n].Store(serial)
		p.wg.Add(1)
		go p.listen(n, serial)
		return nil
	}
	return fmt.Errorf("Controller anstecken: %w", last)
}

// listen wartet auf Vibration; beim Abstecken bricht der Treiber den Aufruf ab.
func (p *pads) listen(n int, serial uint32) {
	defer p.wg.Done()
	for {
		b := padMsg(12, serial)
		if err := p.ioctl(padIO(0x200, 3), b); err != nil {
			if p.live[n].Load() != serial {
				return
			}
			time.Sleep(200 * time.Millisecond) // noch nicht bereit
			continue
		}
		p.rumble(n, b[8], b[9])
	}
}

func (p *pads) set(n int, s []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.on[n] == 0 {
		if time.Now().Before(p.next) {
			return nil
		}
		err := p.open()
		if err == nil {
			err = p.plug(n)
		}
		if err != nil {
			p.next = time.Now().Add(3 * time.Second)
			return err
		}
	}
	b := padMsg(20, p.on[n])
	b[8], b[9], b[10], b[11] = s[1], s[0], s[2], s[3]
	for i := 4; i < 12; i += 2 {
		b[8+i], b[9+i] = s[i+1], s[i]
	}
	err := p.ioctl(padIO(0x201, 2), b)
	p.last = err
	if err == windows.ERROR_BUSY { // Windows richtet den neuen Controller noch ein
		return nil
	}
	return err
}

func (p *pads) unplug(n int) {
	if p.on[n] != 0 {
		p.live[n].Store(0)
		p.ioctl(padIO(1, 2), padMsg(8, p.on[n]))
		padSerial.Lock()
		padSerial.used[p.on[n]-1] = false
		padSerial.Unlock()
		p.on[n] = 0
	}
}
func (p *pads) remove(n int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if n >= 0 && n < len(p.on) {
		p.unplug(n)
	}
}
func (p *pads) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.h == 0 {
		return
	}
	for n := range p.on {
		p.unplug(n)
	}
	windows.CancelIoEx(p.h, nil)
	p.wg.Wait()
	windows.CloseHandle(p.h)
	p.h = 0
}

// installPadDriver lädt genau die eine geprüfte Fassung und installiert sie ohne Rückfragen.
func installPadDriver() error {
	if padDriver() {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	rq, _ := http.NewRequestWithContext(ctx, "GET", padURL, nil)
	r, err := http.DefaultClient.Do(rq)
	if err != nil {
		return fmt.Errorf("Der Treiber konnte nicht geladen werden: %w", err)
	}
	defer r.Body.Close()
	data, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	if err != nil || r.StatusCode != 200 {
		return fmt.Errorf("Der Treiber konnte nicht geladen werden (%d).", r.StatusCode)
	}
	if s := sha256.Sum256(data); hex.EncodeToString(s[:]) != padSum {
		return errors.New("Die Datei des Treibers ist nicht die erwartete. Es wurde nichts installiert.")
	}
	dir, err := os.MkdirTemp(os.Getenv("SystemRoot")+`\Temp`, "remotelink-")
	if err != nil {
		if dir, err = os.MkdirTemp("", "remotelink-"); err != nil {
			return err
		}
	}
	defer os.RemoveAll(dir)
	exe := filepath.Join(dir, "ViGEmBus.exe")
	if err := os.WriteFile(exe, data, 0o700); err != nil {
		return err
	}
	out, err := exec.CommandContext(ctx, exe, "/quiet", "/norestart").CombinedOutput()
	for i := 0; i < 20 && !padDriver(); i++ {
		time.Sleep(500 * time.Millisecond)
	}
	if padDriver() {
		return nil
	}
	if err != nil {
		return fmt.Errorf("Die Installation ist fehlgeschlagen: %v %.200s", err, out)
	}
	return errors.New("Der Treiber ist installiert, aber noch nicht aktiv. Bitte den PC neu starten.")
}
