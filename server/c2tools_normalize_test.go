package server

import (
	"testing"

	"github.com/Autumn-27/artex/c2"
)

// TestNormalizePublicCallback pins the two callback storage shapes to one
// canonical form — the mismatch caused the perpetual sandbox /check_in 404s.
func TestNormalizePublicCallback(t *testing.T) {
	cases := []struct{ in, want string }{
		{"https://c2.cloudflar.de5.net", "https://c2.cloudflar.de5.net"},
		{"https://c2.cloudflar.de5.net/", "https://c2.cloudflar.de5.net"},
		{"https://c2.cloudflar.de5.net:443", "https://c2.cloudflar.de5.net"},
		{"c2.cloudflar.de5.net", "http://c2.cloudflar.de5.net"},
		{"http://c2.example.com:80", "http://c2.example.com"},
		{"https://C2.Example.COM:8443", "https://c2.example.com:8443"},
		{"  ", ""},
	}
	for _, c := range cases {
		if got := normalizePublicCallback(c.in); got != c.want {
			t.Errorf("normalizePublicCallback(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	// split-shape listener config renders to the same URL as the full-URL shape
	split := &c2.ListenerConfig{CallbackHost: "c2.cloudflar.de5.net", CallbackScheme: "https", CallbackPort: 443}
	full := &c2.ListenerConfig{CallbackHost: "https://c2.cloudflar.de5.net"}
	if a, b := normalizePublicCallback(listenerPublicCallback(split)), normalizePublicCallback(listenerPublicCallback(full)); a != b {
		t.Errorf("split %q != full %q", a, b)
	}
	// https on a non-default port keeps the port
	kept := &c2.ListenerConfig{CallbackHost: "c2.example.com", CallbackScheme: "https", CallbackPort: 8443}
	if got := normalizePublicCallback(listenerPublicCallback(kept)); got != "https://c2.example.com:8443" {
		t.Errorf("explicit port lost: %q", got)
	}
}
