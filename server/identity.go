package main

// Der Ausweis des Servers: ein Schlüssel, der einmal entsteht und bleibt. Die App merkt ihn sich beim
// ersten Verbinden und schickt danach nichts mehr an einen Server, der sich anders ausweist.

import (
	"crypto/hmac"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"log"
	"os"
	"path/filepath"

	"crypto/sha256"
)

// serverCert liefert auch, ob der Schlüssel dauerhaft gespeichert ist.
func serverCert(dir string) (tls.Certificate, []byte, bool, error) {
	f := filepath.Join(dir, "schluessel.pem")
	if b, err := os.ReadFile(f); err == nil {
		if c, err := tls.X509KeyPair(b, b); err == nil {
			fp := sha256.Sum256(c.Certificate[0])
			return c, fp[:], true, nil
		}
		log.Print("Gespeicherter Schlüssel ist unlesbar, ein neuer entsteht")
	}
	c, fp, err := makeCert()
	if err != nil {
		return c, nil, false, err
	}
	k, err := x509.MarshalPKCS8PrivateKey(c.PrivateKey)
	if err != nil {
		return c, nil, false, err
	}
	b := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: c.Certificate[0]}), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: k})...)
	if err := writeSafe(f, b); err != nil {
		log.Printf("Schlüssel lässt sich nicht speichern: %v", err)
		return c, fp, false, nil
	}
	return c, fp, true, nil
}

func writeSafe(f string, b []byte) error {
	if err := os.WriteFile(f+".neu", b, 0o600); err != nil {
		return err
	}
	return os.Rename(f+".neu", f)
}

func (s *Server) key() []byte { return s.pwKey.Load().([]byte) }

// changePassword übernimmt ein neues Passwort (als abgeleiteten Schlüssel, das Salz bleibt) im laufenden
// Betrieb. Erst wenn es sicher gespeichert ist, gilt es.
func (s *Server) changePassword(key []byte, from string) error {
	if len(key) != 32 {
		return errors.New("Das neue Passwort kam unvollständig an.")
	}
	s.pwMu.Lock()
	defer s.pwMu.Unlock()
	if hmac.Equal(key, s.key()) {
		return errors.New("Das ist das bisherige Passwort.")
	}
	b, err := os.ReadFile(s.cfg.path)
	if err != nil {
		return errors.New("Die Einstellungen dort sind nicht lesbar.")
	}
	m := map[string]json.RawMessage{}
	if err := json.Unmarshal(b, &m); err != nil {
		return errors.New("Die Einstellungen dort sind nicht lesbar.")
	}
	m["key"] = json.RawMessage(`"` + base64.StdEncoding.EncodeToString(key) + `"`)
	m["strong"] = json.RawMessage("true")
	if b, err = json.Marshal(m); err != nil {
		return err
	}
	if err := writeSafe(s.cfg.path, b); err != nil {
		return errors.New("Das neue Passwort ließ sich dort nicht speichern.")
	}
	s.pwKey.Store(key)
	s.strong.Store(true)
	log.Printf("Passwort geändert von %s", from)
	s.book.add("passwort", from, "", 0)
	// Andere Geräte, die noch mit dem alten Passwort verbunden sind, müssen sich neu anmelden
	s.connMu.Lock()
	defer s.connMu.Unlock()
	for c, h := range s.conns {
		if h != from {
			c.Close()
		}
	}
	return nil
}
