package c2

import (
	"fmt"
	"net"
	"net/url"
	"strings"

	"github.com/Autumn-27/artex/db"
)

// ResolveBeaconDialHost decides the host an implant should dial (no port).
// Priority: explicitOverride > listener config callback_host > bind_host
// (0.0.0.0/::/"" → detectExternalIP, falling back to 127.0.0.1 with a warning).
// Inside Docker the detected address is the container IP, so operators behind
// NAT should set callback_host (or pass an explicit host) — the agent tool
// surface takes one for exactly this reason.
func ResolveBeaconDialHost(listener *db.C2Listener, explicitOverride string, logger Logger, listenerID string) string {
	if h := strings.TrimSpace(explicitOverride); h != "" {
		return h
	}
	cfg := &ListenerConfig{}
	if listener != nil && listener.ConfigJSON != "" {
		_ = parseJSON(listener.ConfigJSON, cfg)
	}
	if h := strings.TrimSpace(cfg.CallbackHost); h != "" {
		return h
	}
	if listener == nil {
		return "127.0.0.1"
	}
	host := strings.TrimSpace(listener.BindHost)
	if host == "0.0.0.0" || host == "" || host == "::" {
		host = detectExternalIP()
		if host == "" {
			if logger != nil {
				logger.Warnf("listener binds 0.0.0.0 but no external IP detected, falling back to 127.0.0.1; set callback_host or pass an explicit host (listener %s)", listenerID)
			}
			return "127.0.0.1"
		}
	}
	return host
}

// ValidateBeaconDialHost accepts a bare host only — never a URL, port or shell
// fragment (this string lands inside generated one-liners).
func ValidateBeaconDialHost(host string) error {
	if host == "" || len(host) > 253 {
		return fmt.Errorf("callback host must be an IP address or hostname without a scheme, path or port")
	}
	if net.ParseIP(host) != nil {
		return nil
	}
	name := strings.TrimSuffix(host, ".")
	numeric := true
	for _, c := range name {
		if c != '.' && (c < '0' || c > '9') {
			numeric = false
		}
	}
	if numeric {
		return fmt.Errorf("callback host contains an invalid IP address")
	}
	for _, label := range strings.Split(name, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return fmt.Errorf("callback hostname has an invalid label")
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-') {
				return fmt.Errorf("callback host must be an IP address or hostname without a scheme, path or port")
			}
		}
	}
	return nil
}

// detectExternalIP reports the source address of a UDP dial to a public
// resolver — no packet leaves the machine (UDP is connectionless), but the
// kernel picks the route's source IP. Empty when every dial fails.
func detectExternalIP() string {
	for _, target := range []string{"8.8.8.8:80", "1.1.1.1:80"} {
		conn, err := net.Dial("udp", target)
		if err != nil {
			continue
		}
		local := conn.LocalAddr().String()
		_ = conn.Close()
		if host, _, err := net.SplitHostPort(local); err == nil && host != "" {
			return host
		}
	}
	return ""
}

// DetectExternalIP is the exported wrapper over detectExternalIP (used to tell
// the operator which public host their SOCKS5 port is reachable on).
func DetectExternalIP() string { return detectExternalIP() }

// IsCallbackURL reports whether s is a full http(s):// URL — the CDN-fronted
// callback form (e.g. https://c2.example.com). Bare hosts return false.
func IsCallbackURL(s string) bool {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "http://") && !strings.HasPrefix(s, "https://") {
		return false
	}
	_, err := url.ParseRequestURI(s) // parseable; deep validation in ValidateCallbackURL
	return err == nil
}

// ValidateCallbackURL accepts http(s)://host[:port] with no path/query/userinfo
// — the form the curl beacon can dial directly. The host part goes through the
// same bare-host validation.
func ValidateCallbackURL(raw string) error {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("callback URL must be http:// or https://host[:port]")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("callback URL scheme must be http or https")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("callback URL must not carry credentials, query or fragment")
	}
	if u.Path != "" && u.Path != "/" {
		return fmt.Errorf("callback URL must not carry a path")
	}
	if p := u.Port(); p != "" {
		var port int
		if _, err := fmt.Sscanf(p, "%d", &port); err != nil || port < 1 || port > 65535 {
			return fmt.Errorf("callback URL port must be in 1..65535")
		}
	}
	return ValidateBeaconDialHost(u.Hostname())
}
