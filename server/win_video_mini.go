//go:build windows && mini

package main

import "errors"

func newVideoEncoder(w, h, fps, kbit int, mask byte) (videoEncoder, error) {
	return nil, errors.New("nicht in der Miniversion")
}
