package main

// Ton für einen Lautsprecher (Sonos): endloser MP3-Stream mit eigenem Ticket, das von Anfang an nur
// für die Adresse dieses Lautsprechers gilt.

import (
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
	fmt.Fprint(c, "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nCache-Control: no-store\r\nAccept-Ranges: none\r\nicy-name: RemoteLink\r\nConnection: close\r\n\r\n")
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
	begin := time.Now()
	sent := int64(0) // Millisekunden
	write := func(b []byte) bool {
		c.SetDeadline(time.Now().Add(30 * time.Second))
		_, err := c.Write(b)
		sent += int64(len(b)) / mp3Rate
		return err == nil
	}
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	alive := time.Now()
	for {
		var ch chan []byte
		if sub != nil {
			ch = sub.ch
		}
		select {
		case <-t.done:
			return
		case b, open := <-ch:
			if !open {
				st, sub = nil, nil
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
			for behind := time.Since(begin).Milliseconds() - sent; behind > 400; behind -= 24 {
				if !write(mp3Silence) {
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
