package main

// Ton für einen Lautsprecher (Sonos): endloser MP3- oder WAV-Strom mit eigenem Ticket, das von Anfang an nur
// für die Adresse dieses Lautsprechers gilt.

import (
	"encoding/binary"
	"fmt"
	"log"
	"net"
	"time"
)

const mp3Rate = 24 // Bytes je Millisekunde bei 192 kbit/s

// Ein stilles Bild MPEG-1 Layer III, 48 kHz, stereo, 192 kbit/s (24 ms)
var mp3Silence = func() []byte {
	b := make([]byte, 576)
	copy(b, []byte{0xFF, 0xFB, 0xB4, 0x00})
	return b
}()

func (h *castHub) createAudio(ip net.IP, monitor string, o castOpts) (string, error) {
	if ip == nil || ip.To4() == nil || !localAddr(ip) || ip.IsLoopback() && !testSpeaker {
		return "", fmt.Errorf("Die Adresse des Lautsprechers ist ungültig.")
	}
	k, err := h.create(1, monitor, o)
	if err != nil {
		return "", err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	t := h.m[k[0]]
	t.speaker, t.ip = true, ip.To4().String()
	return k[0], nil
}

func (s *Server) audio(c net.Conn, key, ip string, head bool) {
	h := s.cast
	h.mu.Lock()
	h.sweep()
	t := h.m[key]
	ok := t != nil && t.speaker && t.ip == ip
	if ok {
		t.expires = time.Now().Add(ticketIdle)
	}
	h.mu.Unlock()
	if !ok {
		log.Printf("Lautsprecher ohne gültiges Ticket: %s", ip)
		httpReply(c, 403, "text/plain", nil)
		return
	}
	kind, extra := "audio/mpeg", "Accept-Ranges: none\r\nicy-name: RemoteLink\r\n"
	if t.opts.Wav {
		kind, extra = "audio/wav", ""
	}
	fmt.Fprintf(c, "HTTP/1.1 200 OK\r\nContent-Type: %s\r\nCache-Control: no-store\r\n%sConnection: close\r\n\r\n", kind, extra)
	if head {
		return
	}
	s.active.Add(1)
	defer s.active.Add(-1)
	log.Printf("Lautsprecher verbunden: %s", ip)
	defer log.Printf("Lautsprecher getrennt: %s", ip)
	go h.video.source(15 * time.Second)
	var st *castStream
	var sub *castSub
	defer func() {
		if st != nil {
			h.video.unsubscribe(st, sub)
		}
	}()
	// late: so viel darf fehlen, bevor Stille einspringt. early: weiter darf der Ton nicht vorauslaufen.
	rate, silence, late, early := int64(mp3Rate), mp3Silence, int64(400), int64(1<<40)
	if t.opts.Wav {
		rate, silence, late, early = wavRate, make([]byte, 20*wavRate), 120, 120
		if p, ok := c.(*peekConn); ok {
			c = p.Conn
		}
		if tcp, ok := c.(*net.TCPConn); ok {
			tcp.SetWriteBuffer(32 << 10) // sonst staut sich hier unbemerkt Ton an
		}
		c.SetDeadline(time.Now().Add(30 * time.Second))
		if _, err := c.Write(wavHeader()); err != nil {
			return
		}
	}
	begin := time.Now()
	sent := int64(0) // Millisekunden
	write := func(b []byte) bool {
		c.SetDeadline(time.Now().Add(30 * time.Second))
		at := time.Now()
		_, err := c.Write(b)
		sent += int64(len(b)) / rate
		// Der Lautsprecher nahm eine Weile nichts an: Versäumtes nicht nachreichen, sonst wächst die Verzögerung
		if d := time.Since(at); t.opts.Wav && d > 200*time.Millisecond {
			begin = begin.Add(d)
			for n := len(subCh(sub)); n > 0; n-- {
				select {
				case <-sub.ch:
				default:
				}
			}
		}
		return err == nil
	}
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	alive := time.Now()
	for {
		ch := subCh(sub)
		select {
		case <-t.done:
			return
		case b, open := <-ch:
			if !open {
				st, sub = nil, nil
				continue
			}
			if sent-time.Since(begin).Milliseconds() > early {
				continue
			}
			if !write(b[2:]) {
				return
			}
		case <-tick.C:
			if sub == nil {
				st, sub = h.video.subscribe(t.monitor, t.opts, subMP3)
			}
			// Kommt nichts (Start, gesperrter PC), läuft Stille weiter, sonst bricht der Lautsprecher ab
			for time.Since(begin).Milliseconds()-sent > late {
				if !write(silence) {
					return
				}
			}
			if time.Since(alive) > time.Minute {
				alive = time.Now()
				h.mu.Lock()
				t.expires = time.Now().Add(ticketIdle)
				h.mu.Unlock()
			}
		}
	}
}

func subCh(s *castSub) chan []byte {
	if s == nil {
		return nil
	}
	return s.ch
}

const wavRate = 192 // Bytes je Millisekunde: 48 kHz, 16 Bit, stereo

// Kopf einer WAV-Datei mit der größtmöglichen Länge (gut sechs Stunden)
func wavHeader() []byte {
	b := make([]byte, 44)
	le := binary.LittleEndian
	copy(b, "RIFF")
	le.PutUint32(b[4:], 0xffffffff)
	copy(b[8:], "WAVEfmt ")
	le.PutUint32(b[16:], 16)
	le.PutUint16(b[20:], 1)
	le.PutUint16(b[22:], 2)
	le.PutUint32(b[24:], 48000)
	le.PutUint32(b[28:], 192000)
	le.PutUint16(b[32:], 4)
	le.PutUint16(b[34:], 16)
	copy(b[36:], "data")
	le.PutUint32(b[40:], 0xffffffff-36)
	return b
}
