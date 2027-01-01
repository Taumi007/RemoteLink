//go:build mini

package main

// Spielemodus und Controller gibt es in der Miniversion nicht.

import "errors"

func serveGame(*frameConn, *rights) error { return errors.New("nicht in der Miniversion") }
func serveBench(*frameConn) error         { return errors.New("nicht in der Miniversion") }
func padDriver() bool                     { return false }
func installPadDriver() error             { return errors.New("nicht in der Miniversion") }
