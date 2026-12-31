//go:build windows && mini

package main

import (
	"crypto/x509"
	_ "embed"
)

// Zertifizierungsstellen, über die GitHub ausliefert (Auszug aus der Liste von Mozilla)
//
//go:embed roots.pem
var rootsPEM []byte

func ownRoots() *x509.CertPool {
	p := x509.NewCertPool()
	p.AppendCertsFromPEM(rootsPEM)
	return p
}
