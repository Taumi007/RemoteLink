//go:build !windows

package main

// Nur zum Testen unter Linux: Video über ffmpeg, bewegter Bereich nach Zuruf (Datei BEWEGUNG).

import (
	"bufio"
	"errors"
	"io"
	"os"
	"os/exec"
	"strconv"
	"time"
)

func fakeMotion(p []byte, f *fake) {
	file := os.Getenv("BEWEGUNG")
	if file == "" {
		return
	}
	if _, err := os.Stat(file); err != nil {
		return
	}
	n := int(time.Now().UnixMilli()/16) % 512
	for y := 320; y < 640; y++ {
		for x := 128; x < 768; x++ {
			o := (y*f.w + x) * 4
			v := byte((x + n) / 2)
			p[o], p[o+1], p[o+2] = 40, v, 255-v
		}
	}
}

type ffmpeg struct {
	cmd   *exec.Cmd
	in    io.WriteCloser
	out   chan []byte
	codec byte
}

func newVideoEncoder(w, h, fps, kbit int, mask byte) (videoEncoder, error) {
	if os.Getenv("BEWEGUNG") == "" {
		return nil, errors.New("nur im Test")
	}
	args := []string{"-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "nv12", "-colorspace", "bt709", "-color_range", "tv", "-s", strconv.Itoa(w) + "x" + strconv.Itoa(h), "-r", strconv.Itoa(fps), "-i", "-"}
	args = append(args, "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-x264-params", "aud=1:keyint=100000:sliced-threads=0:threads=1:sync-lookahead=0", "-b:v", strconv.Itoa(kbit)+"k", "-f", "h264", "-flush_packets", "1", "-")
	e := &ffmpeg{cmd: exec.Command("ffmpeg", args...), out: make(chan []byte, 8), codec: codecH264}
	e.cmd.Stderr = os.Stderr
	e.in, _ = e.cmd.StdinPipe()
	o, _ := e.cmd.StdoutPipe()
	if err := e.cmd.Start(); err != nil {
		return nil, err
	}
	go func() { // was innerhalb von 3 ms zusammenkommt, ist ein Bild
		r := bufio.NewReaderSize(o, 1<<20)
		parts := make(chan []byte, 64)
		go func() {
			for {
				b := make([]byte, 1<<16)
				n, err := r.Read(b)
				if err != nil {
					close(parts)
					return
				}
				parts <- b[:n]
			}
		}()
		var acc []byte
		for {
			t := time.Hour
			if len(acc) > 0 {
				t = 3 * time.Millisecond
			}
			select {
			case b, ok := <-parts:
				if !ok {
					close(e.out)
					return
				}
				acc = append(acc, b...)
			case <-time.After(t):
				e.out <- acc
				acc = nil
			}
		}
	}()
	return e, nil
}

func (e *ffmpeg) Encode(nv []byte, key bool) ([]byte, bool, error) {
	if _, err := e.in.Write(nv); err != nil {
		return nil, false, err
	}
	select {
	case b := <-e.out:
		k, _ := isKeyPacket(b, e.codec)
		return b, k, nil
	case <-time.After(time.Second):
		return nil, false, nil
	}
}
func (e *ffmpeg) SetRate(int)                {}
func (e *ffmpeg) Info() (byte, bool, string) { return e.codec, false, "ffmpeg" }
func (e *ffmpeg) Close()                     { e.in.Close(); e.cmd.Process.Kill(); e.cmd.Wait() }
