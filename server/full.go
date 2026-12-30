//go:build !mini

package main

import "errors"

const mini = false

func setup() error { return errors.New("Bitte über die App RemoteLink einrichten.") }
