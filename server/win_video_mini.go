//go:build windows && mini

package main

import "errors"

func newVideoEncoder(w, h, fps, kbit int, mask byte) (videoEncoder, error) {
	return nil, errors.New("nicht in der Miniversion")
}

type duplicator struct{}

func (d *duplicator) close()                        {}
func (d *duplicator) grab(a Monitor, _ []byte) bool { return false }
