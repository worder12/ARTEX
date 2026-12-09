// Package c2 is ARTEX's Command & Control framework, ported from CyberStrikeAI
// (internal/c2, Apache-2.0) onto the ARTEX PostgreSQL layer.
//
// Design carried over from the source project:
//   - Manager is the single facade the server layer talks to (REST handlers and
//     agent tools); it owns the DB handle, the in-process event bus and the map
//     of running listener instances.
//   - Listener is a small interface; concrete transports register factories in
//     a registry. Phase 1 ships tcp_reverse (classic reverse shell + task
//     dispatch); the schema and crypto are ready for the encrypted CSB1 beacon
//     and HTTP listeners in phase 2.
//   - Task scheduling is database-driven (c2_tasks) plus an in-memory EventBus
//     for real-time SSE notifications; state survives restarts and listeners
//     marked running are re-armed at boot.
package c2

import (
	"errors"
	"strings"
	"time"
)

// ListenerType matches c2_listeners.type. tcp_reverse = classic shell;
// http_beacon/https_beacon = polling channel (firewall/CDN friendly).
type ListenerType string

const (
	ListenerTypeTCPReverse  ListenerType = "tcp_reverse"
	ListenerTypeHTTPBeacon  ListenerType = "http_beacon"
	ListenerTypeHTTPSBeacon ListenerType = "https_beacon"
)

// AllListenerTypes lists the listener types this build can start.
func AllListenerTypes() []ListenerType {
	return []ListenerType{ListenerTypeTCPReverse, ListenerTypeHTTPBeacon, ListenerTypeHTTPSBeacon}
}

// IsValidListenerType reports whether t names a supported listener type.
func IsValidListenerType(t string) bool {
	t = strings.ToLower(strings.TrimSpace(t))
	for _, lt := range AllListenerTypes() {
		if string(lt) == t {
			return true
		}
	}
	return false
}

// SessionStatus matches c2_sessions.status.
type SessionStatus string

const (
	SessionActive   SessionStatus = "active"
	SessionSleeping SessionStatus = "sleeping"
	SessionDead     SessionStatus = "dead"
	SessionKilled   SessionStatus = "killed"
)

// TaskStatus matches c2_tasks.status.
type TaskStatus string

const (
	TaskQueued    TaskStatus = "queued"
	TaskSent      TaskStatus = "sent"
	TaskRunning   TaskStatus = "running"
	TaskSuccess   TaskStatus = "success"
	TaskFailed    TaskStatus = "failed"
	TaskCancelled TaskStatus = "cancelled"
)

// TaskType enumerates the task verbs a listener/implement can execute. The
// tcp_reverse listener executes the shell-shaped subset; the rest arrive with
// the phase-2 transports.
type TaskType string

const (
	TaskTypeExec       TaskType = "exec"
	TaskTypeShell      TaskType = "shell"
	TaskTypePwd        TaskType = "pwd"
	TaskTypeCd         TaskType = "cd"
	TaskTypeLs         TaskType = "ls"
	TaskTypePs         TaskType = "ps"
	TaskTypeKillProc   TaskType = "kill_proc"
	TaskTypeUpload     TaskType = "upload"
	TaskTypeListDir    TaskType = "list_dir"   // structured directory listing (find -printf)
	TaskTypeFileDelete TaskType = "file_delete" // remove one file on the target
	TaskTypeDownload   TaskType = "download"
	TaskTypeScreenshot TaskType = "screenshot"
	TaskTypeSleep      TaskType = "sleep"
	TaskTypeExit       TaskType = "exit"
	TaskTypeSelfDelete TaskType = "self_delete"
)

// AllTaskTypes lists every task type for schema enums and validation.
func AllTaskTypes() []TaskType {
	return []TaskType{
		TaskTypeExec, TaskTypeShell,
		TaskTypePwd, TaskTypeCd, TaskTypeLs, TaskTypePs, TaskTypeKillProc, TaskTypeListDir, TaskTypeFileDelete,
		TaskTypeUpload, TaskTypeDownload, TaskTypeScreenshot,
		TaskTypeSleep, TaskTypeExit, TaskTypeSelfDelete,
	}
}

// IsDangerousTaskType marks the task types that need explicit human approval
// (the CyberStrikeAI L1-L5 idea, mapped onto ARTEX's intercept layer at the
// tool boundary). Phase 1's agent tool only issues exec/shell/read-only types;
// the flag drives the REST path and future transports.
func IsDangerousTaskType(t TaskType) bool {
	switch t {
	case TaskTypeKillProc, TaskTypeUpload, TaskTypeSelfDelete:
		return true
	}
	return false
}

// ListenerConfig is the decoded c2_listeners.config_json.
type ListenerConfig struct {
	// HTTP beacon endpoint paths (http_beacon/https_beacon only).
	BeaconCheckInPath string `json:"beacon_check_in_path,omitempty"` // default "/check_in"
	BeaconTasksPath   string `json:"beacon_tasks_path,omitempty"`    // default "/tasks"
	BeaconResultPath  string `json:"beacon_result_path,omitempty"`   // default "/result"
	BeaconUploadPath  string `json:"beacon_upload_path,omitempty"`   // default "/upload"
	// HTTPS-only: operator cert paths; empty → ephemeral self-signed.
	TLSCertPath string `json:"tls_cert_path,omitempty"`
	TLSKeyPath  string `json:"tls_key_path,omitempty"`
	// Operator-set default sleep/jitter for beacon sessions (0 = interactive).
	DefaultSleep  int `json:"default_sleep,omitempty"`
	DefaultJitter int `json:"default_jitter,omitempty"`
	// OPSEC: optional command deny regexes, enforced at enqueue time.
	CommandDenyRegex []string `json:"command_deny_regex,omitempty"`
	// MaxConcurrentTasks caps queued+sent tasks per session (0 = unlimited).
	MaxConcurrentTasks int `json:"max_concurrent_tasks,omitempty"`
	// CallbackHost is the host implants dial back to (NAT/container scenarios
	// where bind_host is not the address the target sees).
	CallbackHost string `json:"callback_host,omitempty"`
	// CallbackPort is the port implants dial (0 = bind_port). Behind a CDN/
	// tunnel the public port differs from the bind port (e.g. 443 vs 4443).
	CallbackPort int `json:"callback_port,omitempty"`
	// CallbackScheme overrides the URL scheme derived from the listener type
	// ("https" when a plain-HTTP listener sits behind a TLS-terminating proxy).
	CallbackScheme string `json:"callback_scheme,omitempty"`
	// AllowLegacyShell admits unencrypted classic reverse shells (bash -i >&
	// /dev/tcp, nc, ...). Meaningful for tcp_reverse only; ARTEX has no CSB1
	// beacon server yet, so tcp listeners always accept classic shells.
	AllowLegacyShell bool `json:"allow_legacy_shell,omitempty"`
}

// ApplyDefaults fills unset fields with the documented defaults.
func (c *ListenerConfig) ApplyDefaults() {
	if strings.TrimSpace(c.BeaconCheckInPath) == "" {
		c.BeaconCheckInPath = "/check_in"
	}
	if strings.TrimSpace(c.BeaconTasksPath) == "" {
		c.BeaconTasksPath = "/tasks"
	}
	if strings.TrimSpace(c.BeaconResultPath) == "" {
		c.BeaconResultPath = "/result"
	}
	if strings.TrimSpace(c.BeaconUploadPath) == "" {
		c.BeaconUploadPath = "/upload"
	}
	if c.DefaultSleep < 0 {
		c.DefaultSleep = 0
	}
	if c.DefaultJitter < 0 {
		c.DefaultJitter = 0
	}
	if c.DefaultJitter > 100 {
		c.DefaultJitter = 100
	}
}

// ImplantCheckInRequest is the (decrypted) registration/heartbeat body.
type ImplantCheckInRequest struct {
	ImplantUUID   string                 `json:"uuid"`
	Hostname      string                 `json:"hostname"`
	Username      string                 `json:"username"`
	OS            string                 `json:"os"`
	Arch          string                 `json:"arch"`
	PID           int                    `json:"pid"`
	ProcessName   string                 `json:"process_name"`
	IsAdmin       bool                   `json:"is_admin"`
	InternalIP    string                 `json:"internal_ip"`
	ExternalIP    string                 `json:"external_ip,omitempty"`
	UserAgent     string                 `json:"user_agent,omitempty"`
	SleepSeconds  int                    `json:"sleep_seconds"`
	JitterPercent int                    `json:"jitter_percent"`
	Metadata      map[string]interface{} `json:"metadata,omitempty"`
}

// ImplantCheckInResponse is the server's check-in receipt.
type ImplantCheckInResponse struct {
	SessionID  string `json:"session_id"`
	NextSleep  int    `json:"next_sleep"`
	NextJitter int    `json:"next_jitter"`
	HasTasks   bool   `json:"has_tasks"`
	ServerTime int64  `json:"server_time"`
}

// TaskEnvelope is the server→implant task dispatch body.
type TaskEnvelope struct {
	TaskID   string                 `json:"task_id"`
	TaskType string                 `json:"task_type"`
	Payload  map[string]interface{} `json:"payload"`
}

// TaskResultReport is the implant→server result body.
type TaskResultReport struct {
	TaskID     string `json:"task_id"`
	Success    bool   `json:"success"`
	Output     string `json:"output,omitempty"`
	OutputB64  string `json:"output_b64,omitempty"`
	Error      string `json:"error,omitempty"`
	ErrorB64   string `json:"error_b64,omitempty"`
	BlobBase64 string `json:"blob_b64,omitempty"`
	BlobSuffix string `json:"blob_suffix,omitempty"`
	StartedAt  int64  `json:"started_at"`
	EndedAt    int64  `json:"ended_at"`
}

// CommonError is the module's error type; HTTP is the suggested status code.
type CommonError struct {
	Code    string
	Message string
	HTTP    int
}

func (e *CommonError) Error() string {
	if e == nil {
		return ""
	}
	return e.Message
}

// Sentinel errors for errors.Is comparisons.
var (
	ErrListenerNotFound = &CommonError{Code: "listener_not_found", Message: "listener not found", HTTP: 404}
	ErrSessionNotFound  = &CommonError{Code: "session_not_found", Message: "session not found", HTTP: 404}
	ErrTaskNotFound     = &CommonError{Code: "task_not_found", Message: "task not found", HTTP: 404}
	ErrInvalidInput     = &CommonError{Code: "invalid_input", Message: "invalid input", HTTP: 400}
	ErrAuthFailed       = &CommonError{Code: "auth_failed", Message: "auth failed", HTTP: 401}
	ErrPortInUse        = &CommonError{Code: "port_in_use", Message: "port already in use", HTTP: 409}
	ErrListenerRunning  = &CommonError{Code: "listener_running", Message: "listener already running", HTTP: 409}
	ErrListenerStopped  = &CommonError{Code: "listener_stopped", Message: "listener not running", HTTP: 409}
	ErrUnsupportedType  = &CommonError{Code: "unsupported_type", Message: "unsupported listener type", HTTP: 400}
	ErrDisabled         = &CommonError{Code: "c2_disabled", Message: "c2 not enabled", HTTP: 503}
)

// SafeBindPort validates a TCP port range.
func SafeBindPort(port int) error {
	if port < 1 || port > 65535 {
		return errors.New("port must be in 1..65535")
	}
	return nil
}

// NowUnixMillis is the shared millisecond timestamp helper.
func NowUnixMillis() int64 {
	return time.Now().UnixNano() / int64(time.Millisecond)
}
