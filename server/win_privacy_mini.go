//go:build windows && mini

package main

import "errors"

func privacyPossible() bool         { return false }
func startPrivacy() (func(), error) { return nil, errors.New("Das kann der Mini-Server nicht.") }
func notice(string)                 {}
func lockFirst()                    {}
