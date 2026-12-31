package main

// Ton beim Fernsteuern: Der Server nimmt auf, was dieser PC gerade abspielt, und schickt es unkomprimiert
// (16 Bit). Bei Stille geht nichts über die Leitung. Rahmen: 0 = Angaben als JSON, 1 = Ton.

import (
	"encoding/binary"
	"encoding/json"
	"log"
	"math"
	"time"
)

type audioWish struct {
	Mute bool `json:"mute"` // Lautsprecher an diesem PC so lange stumm
	Low  bool `json:"low"`  // langsame Leitung: mono, halbe Abtastrate
}

// audioOut wandelt aufgenommenen Ton (Gleitkomma, beliebig viele Kanäle) um und stellt ihn in die Warteschlange.
type audioOut struct {
	q        chan []byte
	low      bool
	rate, ch int
	odd      float32
	half     bool
	quiet    int // so viele stille Abtastwerte in Folge
}

func (o *audioOut) push(b []byte) {
	select {
	case o.q <- b:
	default: // Leitung zu langsam: lieber eine Lücke als wachsende Verzögerung
	}
}

func (o *audioOut) info(v map[string]any) {
	b, _ := json.Marshal(v)
	o.push(append([]byte{0}, b...))
}

func (o *audioOut) format(rate int) {
	o.rate, o.ch, o.half, o.quiet = rate, 2, false, 0
	if o.low {
		o.rate, o.ch = rate/2, 1
	}
	o.info(map[string]any{"rate": o.rate, "ch": o.ch})
}

func s16(v float32) uint16 {
	return uint16(int16(math.Max(-32768, math.Min(32767, math.Round(float64(v)*32767)))))
}

// samples nimmt verschränkte Werte an. Mehr als zwei Kanäle werden auf links und rechts gemischt.
func (o *audioOut) samples(p []float32, ch int) {
	silent := true
	for _, v := range p {
		if v > 1e-5 || v < -1e-5 {
			silent = false
			break
		}
	}
	if !silent {
		o.quiet = 0
	} else if o.quiet += len(p) / ch; o.quiet > o.rate/2 {
		return
	}
	out := make([]byte, 1, 1+len(p)/ch*4)
	out[0] = 1
	for ; len(p) >= ch; p = p[ch:] {
		l, r := p[0], p[0]
		if ch > 1 {
			r = p[1]
		}
		if ch >= 4 { // 4 und 5.1/7.1: Mitte und hintere Lautsprecher dazu, der Tieftöner entfällt
			i := 2
			if ch >= 6 {
				l, r = l+0.7*p[2], r+0.7*p[2]
				i = 4
			}
			for ; i+1 < ch; i += 2 {
				l, r = l+0.7*p[i], r+0.7*p[i+1]
			}
		}
		if !o.low {
			out = binary.LittleEndian.AppendUint16(binary.LittleEndian.AppendUint16(out, s16(l)), s16(r))
			continue
		}
		if o.half = !o.half; o.half {
			o.odd = l + r
		} else {
			out = binary.LittleEndian.AppendUint16(out, s16((o.odd+l+r)/4))
		}
	}
	if len(out) > 1 {
		o.push(out)
	}
}

func serveAudio(c *frameConn, mayMute bool) error {
	var w audioWish
	c.SetReadDeadline(time.Now().Add(15 * time.Second))
	if err := c.readJSON(&w, 4<<10); err != nil {
		return err
	}
	c.SetReadDeadline(time.Time{})
	stop, ended := make(chan struct{}), make(chan struct{})
	o := &audioOut{q: make(chan []byte, 30), low: w.Low}
	go func() {
		defer close(ended)
		defer func() {
			if r := recover(); r != nil {
				log.Printf("Ton: %v", r)
				c.Close()
			}
		}()
		captureAudio(o, w.Mute && mayMute, stop)
	}()
	go func() { // endet mit der Verbindung
		for {
			if _, err := c.readFrame(4 << 10); err != nil {
				break
			}
		}
		close(stop)
	}()
	for {
		select {
		case b := <-o.q:
			c.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if err := c.writeFrame(b); err != nil {
				c.Close()
				<-ended
				return err
			}
		case <-ended:
			return nil
		}
	}
}
