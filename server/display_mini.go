//go:build mini

package main

import (
	"errors"
)

// Auflösung umstellen gibt es in der Miniversion nicht.

type dispMode struct{ W, H, Hz int }
type dispHub struct{}

var display dispHub

func (dispHub) hold(any, string, int, int) (dispMode, error) {
	return dispMode{}, errors.New("nicht in der Miniversion")
}
func (dispHub) free(any, string, bool) {}
func oneMonitor(string) string         { return "" }
func sameShape(string) bool            { return true }
func displayPossible() bool            { return false }
func restoreDisplay()                  {}
