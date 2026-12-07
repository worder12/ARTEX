package c2

import (
	"github.com/Autumn-27/artex/db"
)

// Listener is the transport abstraction. Manager never sees implementation
// details; concrete transports come from factoryFor by listener type.
type Listener interface {
	// Type returns the listener type string ("tcp_reverse").
	Type() string
	// Start begins listening; a busy port returns ErrPortInUse.
	Start() error
	// Stop halts and releases every goroutine (never panics).
	Stop() error
}

// ListenerCreationCtx carries what a factory needs to build an instance.
type ListenerCreationCtx struct {
	Listener *db.C2Listener
	Config   *ListenerConfig
	Manager  *Manager
	Logger   Logger
}

// ListenerFactory builds a not-yet-started Listener.
type ListenerFactory func(ctx ListenerCreationCtx) (Listener, error)

// factoryFor maps a c2_listeners.type to its factory. Phase 1 ships
// tcp_reverse; unknown types return nil (→ ErrUnsupportedType upstream).
func factoryFor(typeName string) ListenerFactory {
	switch typeName {
	case string(ListenerTypeTCPReverse):
		return NewTCPReverseListener
	case string(ListenerTypeHTTPBeacon):
		return NewHTTPBeaconListener
	case string(ListenerTypeHTTPSBeacon):
		return NewHTTPSBeaconListener
	}
	return nil
}
