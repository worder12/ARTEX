package c2

import (
	"encoding/base64"
	"encoding/json"
	"log"
	"os"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"
)

// Logger is the module's logging surface. CyberStrikeAI used zap; ARTEX logs
// through the stdlib, so this is the thinnest shape both call sites need.
type Logger interface {
	Infof(format string, args ...any)
	Warnf(format string, args ...any)
}

// StdLogger adapts the stdlib logger to Logger (prefix "c2").
func StdLogger() Logger { return stdLogger{} }

type stdLogger struct{}

func (stdLogger) Infof(format string, args ...any) { log.Printf("[c2] "+format, args...) }
func (stdLogger) Warnf(format string, args ...any) { log.Printf("[c2][warn] "+format, args...) }

// nopLogger discards everything (tests).
type nopLogger struct{}

func (nopLogger) Infof(string, ...any) {}
func (nopLogger) Warnf(string, ...any) {}

// childLogger carries per-listener context.
type childLogger struct {
	prefix string
}

func (l childLogger) Infof(format string, args ...any) { log.Printf("[c2]"+l.prefix+" "+format, args...) }
func (l childLogger) Warnf(format string, args ...any) { log.Printf("[c2]"+l.prefix+"[warn] "+format, args...) }

// NormalizeConsoleOutput converts raw implant/shell bytes to UTF-8 text.
// osTag comes from the session's os field (windows → GB18030 first). Ported
// from CyberStrikeAI console_encoding.go.
func NormalizeConsoleOutput(raw []byte, osTag string) string {
	if len(raw) == 0 {
		return ""
	}
	if utf8.Valid(raw) {
		return string(raw)
	}
	osTag = strings.ToLower(strings.TrimSpace(osTag))
	if strings.Contains(osTag, "windows") {
		if out, _, err := transform.Bytes(simplifiedchinese.GB18030.NewDecoder(), raw); err == nil {
			return string(out)
		}
	}
	// non-Windows or failed: GB18030 is the superset fallback.
	if out, _, err := transform.Bytes(simplifiedchinese.GB18030.NewDecoder(), raw); err == nil {
		return string(out)
	}
	return string(raw)
}

// ResolveTaskResultText merges an implant's plain/base64 output pair, decoding
// against the session OS.
func ResolveTaskResultText(plain, b64, sessionOS string) string {
	if strings.TrimSpace(b64) != "" {
		raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
		if err == nil {
			return NormalizeConsoleOutput(raw, sessionOS)
		}
	}
	if plain == "" {
		return ""
	}
	return NormalizeConsoleOutput([]byte(plain), sessionOS)
}

// b64StdEncode is the payload-encoding helper for one-liners.
func b64StdEncode(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

// utf16LEBase64 encodes a PowerShell -EncodedCommand payload (UTF-16LE + b64).
func utf16LEBase64(s string) string {
	var b strings.Builder
	for _, r := range s {
		b.WriteRune(r)
		b.WriteRune(0)
	}
	return base64.StdEncoding.EncodeToString([]byte(b.String()))
}

// thin os wrappers so business code stays readable and testable.
func osMkdirAll(path string, perm os.FileMode) error { return os.MkdirAll(path, perm) }

func osWriteFile(path string, data []byte, perm os.FileMode) error {
	return os.WriteFile(path, data, perm)
}

func base64Decode(s string) ([]byte, error) { return base64.StdEncoding.DecodeString(s) }

// parseJSON is the forgiving config_json decoder used on the hot path.
func parseJSON(s string, v interface{}) error {
	return json.Unmarshal([]byte(s), v)
}
