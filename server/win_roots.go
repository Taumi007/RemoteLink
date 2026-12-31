//go:build windows && !mini

package main

import "crypto/x509"

func ownRoots() *x509.CertPool { return nil } // Windows 10 und neuer pflegt seine Liste selbst
