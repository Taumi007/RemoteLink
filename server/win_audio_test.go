//go:build windows

package main

import (
	"encoding/binary"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func isMuted(t *testing.T) bool {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	pCoInitializeEx.Call(0, 0)
	defer pCoUninitialize.Call()
	e, err := devices()
	if err != nil {
		t.Fatal(err)
	}
	defer e.release()
	d, _, err := speaker(e)
	if err != nil {
		t.Fatal(err)
	}
	defer d.release()
	was, _ := setMute(d, true)
	if !was {
		setMute(d, false)
	}
	return was
}

// Windows spielt einen Sinuston ab, die Aufnahme muss ihn hören, auch wenn der Lautsprecher stumm ist
func TestWindowsSound(t *testing.T) {
	if os.Getenv("TONPROBE") == "" {
		t.Skip("ohne Soundkarte")
	}
	f := filepath.Join(t.TempDir(), "ton.wav")
	n := 44100 * 40
	b := append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(36+n*2))...)
	b = append(b, "WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00"...)
	b = binary.LittleEndian.AppendUint32(b, 44100)
	b = binary.LittleEndian.AppendUint32(b, 88200)
	b = append(b, "\x02\x00\x10\x00data"...)
	b = binary.LittleEndian.AppendUint32(b, uint32(n*2))
	for i := 0; i < n; i++ {
		b = binary.LittleEndian.AppendUint16(b, uint16(int16(16000*math.Sin(2*math.Pi*440*float64(i)/44100))))
	}
	os.WriteFile(f, b, 0o600)
	p := exec.Command("powershell", "-NoProfile", "-Command", "(New-Object Media.SoundPlayer '"+f+"').PlaySync()")
	if err := p.Start(); err != nil {
		t.Fatal(err)
	}
	defer p.Process.Kill()
	t0 := time.Now()
	wait := &audioOut{q: make(chan []byte, 8000)}
	stop, done := make(chan struct{}), make(chan struct{})
	go func() { captureAudio(wait, false, stop); close(done) }()
	for loud := false; !loud; {
		select {
		case x := <-wait.q:
			for i := 1; x[0] == 1 && i+3 < len(x); i += 4 {
				loud = loud || int16(binary.LittleEndian.Uint16(x[i:])) > 8000
			}
		case <-time.After(40 * time.Second):
			t.Fatal("Der Prüfton kommt nicht an")
		}
	}
	t.Logf("Prüfton zu hören nach %v", time.Since(t0).Round(time.Millisecond))
	time.Sleep(time.Second)
	close(stop)
	<-done
	for _, mute := range []bool{false, true} {
		o := &audioOut{q: make(chan []byte, 4000)}
		stop, done := make(chan struct{}), make(chan struct{})
		go func() { captureAudio(o, mute, stop); close(done) }()
		time.Sleep(10 * time.Second)
		if m := isMuted(t); m != mute {
			t.Errorf("stumm: %v statt %v", m, mute)
		}
		close(stop)
		<-done
		if isMuted(t) {
			t.Error("bleibt stumm")
		}
		var v []float64
		peak := 0.0
		for len(o.q) > 0 {
			x := <-o.q
			if x[0] == 0 {
				t.Log(string(x[1:]))
				continue
			}
			for i := 1; i+3 < len(x); i += 4 {
				s := float64(int16(binary.LittleEndian.Uint16(x[i:])))
				v = append(v, s)
				peak = math.Max(peak, math.Abs(s))
			}
		}
		cross := 0
		for i := 1; i < len(v); i++ {
			if v[i-1] < 0 && v[i] >= 0 {
				cross++
			}
		}
		type gap struct{ at, n int }
		var gaps []gap
		for i, z := 0, 0; i <= len(v); i++ {
			if i < len(v) && math.Abs(v[i]) < 40 {
				z++
				continue
			}
			if z > 48 {
				gaps = append(gaps, gap{(i - z) / 48, z / 48})
			}
			z = 0
		}
		t.Logf("Lücken (Beginn, Länge in ms): %v", gaps)
		hz := float64(cross) / math.Max(1, float64(len(v))) * float64(o.rate)
		t.Logf("stumm %v: %d Werte, Spitze %.0f, %.1f Hz", mute, len(v), peak, hz)
		if len(v) < o.rate || peak < 3000 || math.Abs(hz-440) > 3 || len(gaps) > 1 { // eine kurze Lücke beim Einschwingen ist erlaubt
			t.Error("Ton fehlt oder ist verfälscht")
		}
	}
}
