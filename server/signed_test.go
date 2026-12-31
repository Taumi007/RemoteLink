package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
)

func TestSignedList(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	alt, _, _ := ed25519.GenerateKey(nil)
	e := base64.StdEncoding.EncodeToString
	was := updateKey
	defer func() { updateKey = was }()
	h := strings.Repeat("ab", 32)
	body := "RemoteLink 2.0.0\n" + h + "  RemoteLink-Mini-Server-2.0.0-Windows7.exe\n"
	msg := e(ed25519.Sign(priv, []byte(body))) + "\n" + body
	updateKey = e(alt) + "," + e(pub)
	v, l, err := signedList([]byte(msg))
	if err != nil || v != "2.0.0" || miniVersion(l) != v || checksum(l, miniName(v)) != h {
		t.Fatal(v, l, err)
	}
	for _, m := range []string{"", "x", body, strings.Replace(msg, "2.0.0", "3.0.0", 1)} {
		if _, _, err := signedList([]byte(m)); err == nil {
			t.Fatal("angenommen:", m)
		}
	}
	for _, k := range []string{"", e(alt), "quatsch"} {
		updateKey = k
		if _, _, err := signedList([]byte(msg)); err == nil {
			t.Fatal("falscher Schlüssel angenommen:", k)
		}
	}
}
