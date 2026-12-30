package main

import (
	"encoding/binary"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const errMark = 0xFFFFFFFF

type fileEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path,omitempty"`
	Dir   bool   `json:"dir"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
}

type fileReq struct {
	Op    string `json:"op"`
	Path  string `json:"path"`
	To    string `json:"to"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
}

func errText(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "Nicht gefunden."
	case errors.Is(err, fs.ErrPermission):
		return "Zugriff verweigert."
	case errors.Is(err, fs.ErrExist):
		return "Existiert bereits."
	}
	return err.Error()
}

func serveFiles(c *frameConn) error {
	// Zugriffe laufen mit den Rechten des angemeldeten Benutzers, nicht als SYSTEM.
	runtime.LockOSThread()
	undo, err := impersonateUser()
	if err != nil {
		runtime.UnlockOSThread()
		c.writeJSON(map[string]any{"ok": false, "error": err.Error()})
		return err
	}
	// Schlägt das Zurücksetzen fehl, bleibt der Thread gesperrt und endet mit der Goroutine.
	defer func() {
		if undo() == nil {
			runtime.UnlockOSThread()
		}
	}()
	if err := c.writeJSON(map[string]any{"ok": true, "places": places(), "sep": string(filepath.Separator)}); err != nil {
		return err
	}
	for {
		var q fileReq
		if err := c.readJSON(&q, 1<<20); err != nil {
			return err
		}
		var res any
		var e error
		switch q.Op {
		case "list":
			res, e = listDir(q.Path)
		case "stat":
			var st fs.FileInfo
			if st, e = os.Stat(q.Path); e == nil {
				res = fileEntry{Name: st.Name(), Dir: st.IsDir(), Size: st.Size(), Mtime: st.ModTime().UnixMilli()}
			}
		case "mkdir":
			e = os.Mkdir(q.Path, 0o755)
			if errors.Is(e, fs.ErrExist) {
				if st, e2 := os.Stat(q.Path); e2 == nil && st.IsDir() {
					e = nil
				}
			}
		case "rename":
			if _, e2 := os.Lstat(q.To); e2 == nil && !strings.EqualFold(q.Path, q.To) {
				e = fs.ErrExist
			} else {
				e = os.Rename(q.Path, q.To)
			}
		case "delete":
			e = removeSafe(q.Path)
		case "read":
			if err := sendFile(c, q.Path); err != nil {
				return err
			}
			continue
		case "write":
			if err := recvFile(c, q); err != nil {
				return err
			}
			continue
		default:
			e = errors.New("unbekannter Befehl")
		}
		if e != nil {
			err = c.writeJSON(map[string]any{"ok": false, "error": errText(e)})
		} else {
			err = c.writeJSON(map[string]any{"ok": true, "result": res})
		}
		if err != nil {
			return err
		}
	}
}

// deletable: nur vollständige Pfade, niemals ein ganzes Laufwerk.
func deletable(p string) bool {
	c := filepath.Clean(p)
	rest := strings.Trim(c[len(filepath.VolumeName(c)):], `/\`)
	return filepath.IsAbs(p) && filepath.Dir(c) != c && rest != ""
}

func removeSafe(p string) error {
	if !deletable(p) {
		return errors.New("Dieser Ordner kann nicht gelöscht werden.")
	}
	return os.RemoveAll(p)
}

func listDir(p string) ([]fileEntry, error) {
	if p == "" {
		return drives(), nil
	}
	if !filepath.IsAbs(p) {
		return nil, errors.New("Ungültiger Pfad.")
	}
	es, err := os.ReadDir(p)
	if err != nil {
		return nil, err
	}
	out := make([]fileEntry, 0, len(es))
	for _, e := range es {
		st, err := os.Stat(filepath.Join(p, e.Name()))
		if err != nil {
			continue
		}
		if hidden(st) {
			continue
		}
		out = append(out, fileEntry{Name: e.Name(), Dir: st.IsDir(), Size: st.Size(), Mtime: st.ModTime().UnixMilli()})
	}
	return out, nil
}

func sendFile(c *frameConn, p string) error {
	f, err := os.Open(p)
	var st fs.FileInfo
	if err == nil {
		defer f.Close()
		if st, err = f.Stat(); err == nil && st.IsDir() {
			err = errors.New("Das ist ein Ordner.")
		}
	}
	if err != nil {
		return c.writeJSON(map[string]any{"ok": false, "error": errText(err)})
	}
	if err := c.writeJSON(map[string]any{"ok": true, "size": st.Size(), "mtime": st.ModTime().UnixMilli()}); err != nil {
		return err
	}
	buf := make([]byte, 256<<10)
	for {
		n, err := f.Read(buf)
		if n > 0 {
			if e := c.writeFrame(buf[:n]); e != nil {
				return e
			}
		}
		if err == io.EOF {
			return c.writeFrame(nil)
		}
		if err != nil {
			var m [4]byte
			binary.BigEndian.PutUint32(m[:], errMark)
			if _, e := c.Write(m[:]); e != nil {
				return e
			}
			return c.writeJSON(map[string]any{"ok": false, "error": errText(err)})
		}
	}
}

// recvFile schreibt erst in eine Nebendatei, damit bei einem Abbruch nie eine
// halbe Datei die alte ersetzt.
func recvFile(c *frameConn, q fileReq) error {
	if !filepath.IsAbs(q.Path) {
		return c.writeJSON(map[string]any{"ok": false, "error": "Ungültiger Pfad."})
	}
	f, err := os.CreateTemp(filepath.Dir(q.Path), "."+filepath.Base(q.Path)+".*.teil")
	if err != nil {
		return c.writeJSON(map[string]any{"ok": false, "error": errText(err)})
	}
	tmp := f.Name()
	done := false
	defer func() {
		f.Close()
		if !done {
			os.Remove(tmp)
		}
	}()
	if err := c.writeJSON(map[string]any{"ok": true}); err != nil {
		return err
	}
	var werr error
	var total int64
	for {
		b, err := c.readFrame(4 << 20)
		if err != nil {
			return err
		}
		if len(b) == 0 {
			break
		}
		total += int64(len(b))
		if werr == nil {
			_, werr = f.Write(b)
		}
	}
	if werr == nil && total != q.Size {
		werr = errors.New("Datei unvollständig übertragen.")
	}
	if werr == nil {
		f.Chmod(0o644)
		werr = f.Close()
	}
	if werr == nil && q.Mtime > 0 {
		t := time.UnixMilli(q.Mtime)
		os.Chtimes(tmp, t, t)
	}
	if werr == nil {
		werr = os.Rename(tmp, q.Path)
	}
	if werr != nil {
		return c.writeJSON(map[string]any{"ok": false, "error": errText(werr)})
	}
	done = true
	return c.writeJSON(map[string]any{"ok": true})
}
