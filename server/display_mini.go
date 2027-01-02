//go:build mini

package main

import (
	"errors"
	"net"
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
func restoreVmon()                     {}
func removeVmon()                      {}
func vmonState() string                { return "" }
func realMonitor() bool                { return true }
func installVmon() error               { return errors.New("nicht in der Miniversion") }

func linkMbit(net.Conn) int { return 0 }

func endKey(bool, func())          {}
func shutdownPC(string) error      { return errors.New("nicht in der Miniversion") }
func restartPC(bool, string) error { return errors.New("nicht in der Miniversion") }
func leaveSafeMode()               {}

type vmonHub struct{}

var vmon vmonHub

func (vmonHub) hold(any, dispMode, bool) (bool, error) { return false, nil }
func (vmonHub) free(any, bool)                         {}
func (vmonHub) active() bool                           { return false }
func runGameAudio([]string) error                      { return errors.New("nicht in der Miniversion") }
