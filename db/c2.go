package db

import (
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"
)

// C2 module storage, ported from CyberStrikeAI's SQLite schema into the ARTEX
// PostgreSQL layer (tables in migrations/0009_c2.sql). This file only stores and
// fetches rows; lifecycle decisions (start/stop listeners, task dispatch policy,
// watchdogs) live in the c2 package. IDs are text keys with l_/s_/t_/e_ prefixes.

// C2Listener is one operator-created reverse handler. Type is 'tcp_reverse' in
// phase 1; encryption_key/implant_token are generated at creation and reserved
// for the encrypted beacon and HTTP listeners (phase 2) — never returned to the
// frontend (json:"-").
type C2Listener struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	Type          string     `json:"type"`
	BindHost      string     `json:"bindHost"`
	BindPort      int        `json:"bindPort"`
	EncryptionKey string     `json:"-"`
	ImplantToken  string     `json:"-"`
	Status        string     `json:"status"` // stopped|running|error
	ConfigJSON    string     `json:"configJson"`
	Remark        string     `json:"remark"`
	CreatedAt     time.Time  `json:"createdAt"`
	StartedAt     *time.Time `json:"startedAt,omitempty"`
	LastError     string     `json:"lastError,omitempty"`
}

// C2Session is one implant that has checked in through a listener.
type C2Session struct {
	ID            string     `json:"id"`
	DisplayID     int64      `json:"displayId"`
	ListenerID    string     `json:"listenerId"`
	ImplantUUID   string     `json:"implantUuid"`
	Hostname      string     `json:"hostname"`
	Username      string     `json:"username"`
	OS            string     `json:"os"`
	Arch          string     `json:"arch"`
	PID           int        `json:"pid"`
	ProcessName   string     `json:"processName"`
	IsAdmin       bool       `json:"isAdmin"`
	InternalIP    string     `json:"internalIp"`
	ExternalIP    string     `json:"externalIp"`
	UserAgent     string     `json:"userAgent"`
	SleepSeconds  int        `json:"sleepSeconds"`
	JitterPercent int        `json:"jitterPercent"`
	Status        string     `json:"status"` // active|sleeping|dead|killed
	FirstSeenAt   time.Time  `json:"firstSeenAt"`
	LastCheckIn   time.Time  `json:"lastCheckIn"`
	Metadata      JSONMap         `json:"metadata,omitempty"`
	Note          string     `json:"note"`
}

// JSONMap is the JSON-object column type (metadata_json, payload_json,
// data_json). It marshals to a string column while the structs expose objects;
// nil scans back from NULL/'{}'.
type JSONMap map[string]interface{}

// Value/Scan keep metadata_json a string column while the struct exposes an object.
func (j JSONMap) Value() (driver.Value, error) {
	if j == nil {
		return "{}", nil
	}
	b, err := json.Marshal(j)
	return string(b), err
}

func (j *JSONMap) Scan(src interface{}) error {
	switch v := src.(type) {
	case nil:
		*j = nil
		return nil
	case []byte:
		return j.unmarshal(string(v))
	case string:
		return j.unmarshal(v)
	default:
		return errors.New("unsupported metadata_json type")
	}
}

func (j *JSONMap) unmarshal(s string) error {
	s = strings.TrimSpace(s)
	if s == "" || s == "{}" || s == "null" {
		*j = nil
		return nil
	}
	var out map[string]interface{}
	if err := json.Unmarshal([]byte(s), &out); err != nil {
		return err
	}
	*j = out
	return nil
}

// C2Task is one command queued for a session.
type C2Task struct {
	ID             string     `json:"id"`
	SessionID      string     `json:"sessionId"`
	TaskType       string     `json:"taskType"`
	Payload        JSONMap         `json:"payload,omitempty"`
	Status         string     `json:"status"` // queued|sent|running|success|failed|cancelled
	ResultText     string     `json:"resultText,omitempty"`
	ResultBlobPath string     `json:"resultBlobPath,omitempty"`
	Error          string     `json:"error,omitempty"`
	Source         string     `json:"source"` // manual|ai|api
	ApprovalStatus string     `json:"approvalStatus,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
	SentAt         *time.Time `json:"sentAt,omitempty"`
	StartedAt      *time.Time `json:"startedAt,omitempty"`
	CompletedAt    *time.Time `json:"completedAt,omitempty"`
	DurationMS     int64      `json:"durationMs,omitempty"`
}

// C2Event is one audit/SSE event row.
type C2Event struct {
	ID        string    `json:"id"`
	Level     string    `json:"level"` // info|warn|critical
	Category  string    `json:"category"`
	SessionID string    `json:"sessionId,omitempty"`
	TaskID    string    `json:"taskId,omitempty"`
	Message   string    `json:"message"`
	Data      JSONMap   `json:"data,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

// ---------------------------------------------------------------------------
// Listeners
// ---------------------------------------------------------------------------

const c2ListenerCols = `id, name, type, bind_host, bind_port, encryption_key, implant_token,
	status, config_json, remark, created_at, started_at, last_error`

func scanC2Listener(row interface{ Scan(...any) error }) (*C2Listener, error) {
	var l C2Listener
	err := row.Scan(&l.ID, &l.Name, &l.Type, &l.BindHost, &l.BindPort, &l.EncryptionKey, &l.ImplantToken,
		&l.Status, &l.ConfigJSON, &l.Remark, &l.CreatedAt, &l.StartedAt, &l.LastError)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &l, err
}

// CreateC2Listener inserts a listener row; ID and defaults come from the caller.
func (d *DB) CreateC2Listener(l *C2Listener) error {
	if strings.TrimSpace(l.ID) == "" {
		return errors.New("listener id is required")
	}
	if l.CreatedAt.IsZero() {
		l.CreatedAt = time.Now()
	}
	if strings.TrimSpace(l.Status) == "" {
		l.Status = "stopped"
	}
	if strings.TrimSpace(l.ConfigJSON) == "" {
		l.ConfigJSON = "{}"
	}
	_, err := d.Exec(`
INSERT INTO c2_listeners (id, name, type, bind_host, bind_port, encryption_key, implant_token,
	status, config_json, remark, created_at, started_at, last_error)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,'')`,
		l.ID, l.Name, l.Type, l.BindHost, l.BindPort, l.EncryptionKey, l.ImplantToken,
		l.Status, l.ConfigJSON, l.Remark, l.CreatedAt)
	return err
}

// GetC2Listener fetches one listener; nil when absent.
func (d *DB) GetC2Listener(id string) (*C2Listener, error) {
	row := d.QueryRow(`SELECT `+c2ListenerCols+` FROM c2_listeners WHERE id=$1`, id)
	return scanC2Listener(row)
}

// ListC2Listeners returns all listeners, newest first.
func (d *DB) ListC2Listeners() ([]*C2Listener, error) {
	rows, err := d.Query(`SELECT ` + c2ListenerCols + ` FROM c2_listeners ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*C2Listener
	for rows.Next() {
		l, err := scanC2Listener(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// SetC2ListenerStatus updates the runtime status; startedAt nil keeps the old value.
func (d *DB) SetC2ListenerStatus(id, status, lastError string, startedAt *time.Time) error {
	_, err := d.Exec(`
UPDATE c2_listeners
   SET status=$2, last_error=$3, started_at=COALESCE($4, started_at)
 WHERE id=$1`, id, status, lastError, startedAt)
	return err
}

// DeleteC2Listener removes a listener; sessions/tasks cascade.
func (d *DB) DeleteC2Listener(id string) error {
	_, err := d.Exec(`DELETE FROM c2_listeners WHERE id=$1`, id)
	return err
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const c2SessionCols = `id, display_id, listener_id, implant_uuid, hostname, username, os, arch, pid, process_name,
	is_admin, internal_ip, external_ip, user_agent, sleep_seconds, jitter_percent, status,
	first_seen_at, last_check_in, metadata_json, note`

func scanC2Session(row interface{ Scan(...any) error }) (*C2Session, error) {
	var s C2Session
	err := row.Scan(&s.ID, &s.DisplayID, &s.ListenerID, &s.ImplantUUID, &s.Hostname, &s.Username, &s.OS, &s.Arch,
		&s.PID, &s.ProcessName, &s.IsAdmin, &s.InternalIP, &s.ExternalIP, &s.UserAgent,
		&s.SleepSeconds, &s.JitterPercent, &s.Status, &s.FirstSeenAt, &s.LastCheckIn, &s.Metadata, &s.Note)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &s, err
}

// UpsertC2Session inserts or refreshes a session keyed by implant_uuid. The
// caller (c2.Manager) has already merged first-seen/note/sleep fields it wants
// preserved, so the update is a full-row overwrite of the check-in state.
func (d *DB) UpsertC2Session(s *C2Session) error {
	if s.FirstSeenAt.IsZero() {
		s.FirstSeenAt = time.Now()
	}
	if s.LastCheckIn.IsZero() {
		s.LastCheckIn = s.FirstSeenAt
	}
	if strings.TrimSpace(s.Status) == "" {
		s.Status = "active"
	}
	_, err := d.Exec(`
INSERT INTO c2_sessions (id, listener_id, implant_uuid, hostname, username, os, arch, pid, process_name,
	is_admin, internal_ip, external_ip, user_agent, sleep_seconds, jitter_percent, status,
	first_seen_at, last_check_in, metadata_json, note)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
ON CONFLICT (implant_uuid) DO UPDATE SET
	hostname=EXCLUDED.hostname, username=EXCLUDED.username, os=EXCLUDED.os, arch=EXCLUDED.arch,
	pid=EXCLUDED.pid, process_name=EXCLUDED.process_name, is_admin=EXCLUDED.is_admin,
	internal_ip=EXCLUDED.internal_ip, external_ip=EXCLUDED.external_ip, user_agent=EXCLUDED.user_agent,
	status=EXCLUDED.status, last_check_in=EXCLUDED.last_check_in, metadata_json=EXCLUDED.metadata_json,
	note=EXCLUDED.note`,
		s.ID, s.ListenerID, s.ImplantUUID, s.Hostname, s.Username, s.OS, s.Arch, s.PID, s.ProcessName,
		s.IsAdmin, s.InternalIP, s.ExternalIP, s.UserAgent, s.SleepSeconds, s.JitterPercent, s.Status,
		s.FirstSeenAt, s.LastCheckIn, s.Metadata, s.Note)
	return err
}

// GetC2Session fetches one session; nil when absent.
func (d *DB) GetC2Session(id string) (*C2Session, error) {
	row := d.QueryRow(`SELECT `+c2SessionCols+` FROM c2_sessions WHERE id=$1`, id)
	return scanC2Session(row)
}

// GetC2SessionByImplantUUID resolves a session by its implant uuid; nil when absent.
func (d *DB) GetC2SessionByImplantUUID(uuid string) (*C2Session, error) {
	row := d.QueryRow(`SELECT `+c2SessionCols+` FROM c2_sessions WHERE implant_uuid=$1`, uuid)
	return scanC2Session(row)
}

// ListC2SessionsFilter narrows a session listing. Zero filter = all sessions.
type ListC2SessionsFilter struct {
	ListenerID string
	Status     string
}

// ListC2Sessions lists sessions, newest check-in first.
func (d *DB) ListC2Sessions(f ListC2SessionsFilter) ([]*C2Session, error) {
	q := `SELECT ` + c2SessionCols + ` FROM c2_sessions`
	var cond []string
	var args []any
	if f.ListenerID != "" {
		args = append(args, f.ListenerID)
		cond = append(cond, `listener_id=$`+ph(len(args)))
	}
	if f.Status != "" {
		args = append(args, f.Status)
		cond = append(cond, `status=$`+ph(len(args)))
	}
	if len(cond) > 0 {
		q += ` WHERE ` + strings.Join(cond, ` AND `)
	}
	q += ` ORDER BY last_check_in DESC`
	rows, err := d.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*C2Session
	for rows.Next() {
		s, err := scanC2Session(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// SetC2SessionStatus flips a session status (dead/killed/active).
func (d *DB) SetC2SessionStatus(id, status string) error {
	_, err := d.Exec(`UPDATE c2_sessions SET status=$2 WHERE id=$1`, id, status)
	return err
}

// SetC2SessionSleep stores the operator-desired sleep/jitter for a session.
func (d *DB) SetC2SessionSleep(id string, sleepSeconds, jitterPercent int) error {
	_, err := d.Exec(`UPDATE c2_sessions SET sleep_seconds=$2, jitter_percent=$3 WHERE id=$1`,
		id, sleepSeconds, jitterPercent)
	return err
}

// TouchC2Session refreshes the heartbeat timestamp (and status) of a session.
// Killed rows are never touched: a beacon that somehow survived its exit task
// must not resurrect the session (the queued task still reaches it).
func (d *DB) TouchC2Session(id, status string, t time.Time) error {
	_, err := d.Exec(`UPDATE c2_sessions SET last_check_in=$2, status=$3 WHERE id=$1 AND status <> 'killed'`, id, t, status)
	return err
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

const c2TaskCols = `id, session_id, task_type, payload_json, status, result_text, result_blob_path,
	error, source, approval_status, created_at, sent_at, started_at, completed_at, duration_ms`

func scanC2Task(row interface{ Scan(...any) error }) (*C2Task, error) {
	var t C2Task
	var payloadJSON string
	err := row.Scan(&t.ID, &t.SessionID, &t.TaskType, &payloadJSON, &t.Status, &t.ResultText,
		&t.ResultBlobPath, &t.Error, &t.Source, &t.ApprovalStatus, &t.CreatedAt,
		&t.SentAt, &t.StartedAt, &t.CompletedAt, &t.DurationMS)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err == nil && payloadJSON != "" && payloadJSON != "{}" {
		var p map[string]interface{}
		if json.Unmarshal([]byte(payloadJSON), &p) == nil && len(p) > 0 {
			t.Payload = p
		}
	}
	return &t, err
}

// CreateC2Task inserts a queued task; ID/status come from the caller.
func (d *DB) CreateC2Task(t *C2Task) error {
	if strings.TrimSpace(t.ID) == "" {
		return errors.New("task id is required")
	}
	if t.CreatedAt.IsZero() {
		t.CreatedAt = time.Now()
	}
	if strings.TrimSpace(t.Status) == "" {
		t.Status = "queued"
	}
	if strings.TrimSpace(t.Source) == "" {
		t.Source = "manual"
	}
	payload := "{}"
	if len(t.Payload) > 0 {
		if b, err := json.Marshal(t.Payload); err == nil {
			payload = string(b)
		}
	}
	_, err := d.Exec(`
INSERT INTO c2_tasks (id, session_id, task_type, payload_json, status, source, approval_status, created_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		t.ID, t.SessionID, t.TaskType, payload, t.Status, t.Source, t.ApprovalStatus, t.CreatedAt)
	return err
}

// GetC2Task fetches one task; nil when absent.
func (d *DB) GetC2Task(id string) (*C2Task, error) {
	row := d.QueryRow(`SELECT `+c2TaskCols+` FROM c2_tasks WHERE id=$1`, id)
	return scanC2Task(row)
}

// C2TaskUpdate patches a task row; nil fields are left untouched. ExpectedStatus,
// when set, makes the UPDATE conditional (optimistic lock) — a no-op row count
// means the task moved underneath the writer and the caller should re-read.
type C2TaskUpdate struct {
	ExpectedStatus *string
	Status         *string
	ResultText     *string
	ResultBlobPath *string
	Error          *string
	ApprovalStatus *string
	SentAt         *time.Time
	StartedAt      *time.Time
	CompletedAt    *time.Time
	DurationMS     *int64
}

// UpdateC2Task applies a patch; it reports whether the row changed.
func (d *DB) UpdateC2Task(id string, u C2TaskUpdate) (bool, error) {
	var sets []string
	var args []any
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, col+`=$`+ph(len(args)))
	}
	if u.Status != nil {
		add(`status`, *u.Status)
	}
	if u.ResultText != nil {
		add(`result_text`, *u.ResultText)
	}
	if u.ResultBlobPath != nil {
		add(`result_blob_path`, *u.ResultBlobPath)
	}
	if u.Error != nil {
		add(`error`, *u.Error)
	}
	if u.ApprovalStatus != nil {
		add(`approval_status`, *u.ApprovalStatus)
	}
	if u.SentAt != nil {
		add(`sent_at`, *u.SentAt)
	}
	if u.StartedAt != nil {
		add(`started_at`, *u.StartedAt)
	}
	if u.CompletedAt != nil {
		add(`completed_at`, *u.CompletedAt)
	}
	if u.DurationMS != nil {
		add(`duration_ms`, *u.DurationMS)
	}
	if len(sets) == 0 {
		return false, nil
	}
	q := `UPDATE c2_tasks SET ` + strings.Join(sets, `, `) + ` WHERE id=$` + ph(len(args)+1)
	args = append(args, id)
	if u.ExpectedStatus != nil {
		q += ` AND status=$` + ph(len(args)+1)
		args = append(args, *u.ExpectedStatus)
	}
	res, err := d.Exec(q, args...)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ListC2TasksFilter narrows a task listing.
type ListC2TasksFilter struct {
	SessionID string
	Status    string
	Limit     int
}

// ListC2Tasks lists tasks, newest first, capped by Limit (default/0 = 100).
func (d *DB) ListC2Tasks(f ListC2TasksFilter) ([]*C2Task, error) {
	limit := f.Limit
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	q := `SELECT ` + c2TaskCols + ` FROM c2_tasks`
	var cond []string
	var args []any
	if f.SessionID != "" {
		args = append(args, f.SessionID)
		cond = append(cond, `session_id=$`+ph(len(args)))
	}
	if f.Status != "" {
		args = append(args, f.Status)
		cond = append(cond, `status=$`+ph(len(args)))
	}
	if len(cond) > 0 {
		q += ` WHERE ` + strings.Join(cond, ` AND `)
	}
	args = append(args, limit)
	q += ` ORDER BY created_at DESC LIMIT $` + ph(len(args))
	rows, err := d.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*C2Task
	for rows.Next() {
		t, err := scanC2Task(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// CountC2Tasks counts tasks matching the filter.
func (d *DB) CountC2Tasks(f ListC2TasksFilter) (int64, error) {
	q := `SELECT count(*) FROM c2_tasks`
	var cond []string
	var args []any
	if f.SessionID != "" {
		args = append(args, f.SessionID)
		cond = append(cond, `session_id=$`+ph(len(args)))
	}
	if f.Status != "" {
		args = append(args, f.Status)
		cond = append(cond, `status=$`+ph(len(args)))
	}
	if len(cond) > 0 {
		q += ` WHERE ` + strings.Join(cond, ` AND `)
	}
	var n int64
	err := d.QueryRow(q, args...).Scan(&n)
	return n, err
}

// PopQueuedC2Tasks atomically claims up to limit queued+approved tasks for a
// session, flipping them to 'sent'. SELECT ... FOR UPDATE SKIP LOCKED keeps two
// dispatchers from claiming the same row without serializing on each other.
func (d *DB) PopQueuedC2Tasks(sessionID string, limit int) ([]*C2Task, error) {
	if limit <= 0 {
		limit = 50
	}
	tx, err := d.Begin()
	if err != nil {
		return nil, err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	rows, err := tx.Query(`
SELECT id, session_id, task_type, payload_json, status, result_text, result_blob_path,
	error, source, approval_status, created_at, sent_at, started_at, completed_at, duration_ms
FROM c2_tasks
WHERE session_id=$1 AND status='queued' AND (approval_status='' OR approval_status='approved')
ORDER BY created_at ASC
LIMIT $2
FOR UPDATE SKIP LOCKED`, sessionID, limit)
	if err != nil {
		return nil, err
	}
	var list []*C2Task
	for rows.Next() {
		t, err := scanC2Task(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	now := time.Now()
	for _, t := range list {
		if _, err := tx.Exec(`UPDATE c2_tasks SET status='sent', sent_at=$2 WHERE id=$1`, t.ID, now); err != nil {
			return nil, err
		}
		t.Status = "sent"
		t.SentAt = &now
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	committed = true
	return list, nil
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

// AppendC2Event writes one audit event row.
func (d *DB) AppendC2Event(e *C2Event) error {
	if e.CreatedAt.IsZero() {
		e.CreatedAt = time.Now()
	}
	data := "{}"
	if len(e.Data) > 0 {
		if b, err := json.Marshal(e.Data); err == nil {
			data = string(b)
		}
	}
	_, err := d.Exec(`
INSERT INTO c2_events (id, level, category, session_id, task_id, message, data_json, created_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		e.ID, e.Level, e.Category, e.SessionID, e.TaskID, e.Message, data, e.CreatedAt)
	return err
}

// ListC2Events returns recent events, newest first, capped by limit (default 100).
func (d *DB) ListC2Events(limit int) ([]*C2Event, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	rows, err := d.Query(`
SELECT id, level, category, session_id, task_id, message, data_json, created_at
FROM c2_events ORDER BY created_at DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*C2Event
	for rows.Next() {
		var e C2Event
		var dataJSON string
		if err := rows.Scan(&e.ID, &e.Level, &e.Category, &e.SessionID, &e.TaskID, &e.Message,
			&dataJSON, &e.CreatedAt); err != nil {
			return nil, err
		}
		if dataJSON != "" && dataJSON != "{}" {
			var dd map[string]interface{}
			if json.Unmarshal([]byte(dataJSON), &dd) == nil && len(dd) > 0 {
				e.Data = dd
			}
		}
		out = append(out, &e)
	}
	return out, rows.Err()
}

// ph renders a $n placeholder index.
func ph(n int) string { return strconv.Itoa(n) }

// ---------------------------------------------------------------------------
// HTTP beacon identity binding
// ---------------------------------------------------------------------------

// BindC2HTTPIdentity records (or refreshes) the session token an implant
// presented at check_in. First bind wins per (listener, implant); a different
// token for a known identity is rejected (returned false) — that is either a
// second copy of the implant or someone replaying a stolen uuid.
func (d *DB) BindC2HTTPIdentity(listenerID, implantUUID, sessionToken string) (bool, error) {
	if strings.TrimSpace(implantUUID) == "" || strings.TrimSpace(sessionToken) == "" {
		return false, nil
	}
	var ok bool
	err := d.QueryRow(`
INSERT INTO c2_http_identities (listener_id, implant_uuid, session_token, updated_at)
VALUES ($1, $2, $3, now())
ON CONFLICT (listener_id, implant_uuid) DO UPDATE
     SET session_token = CASE WHEN c2_http_identities.session_token = $3 THEN $3 ELSE c2_http_identities.session_token END,
         updated_at    = CASE WHEN c2_http_identities.session_token = $3 THEN now() ELSE c2_http_identities.updated_at END
RETURNING (session_token = $3)`, listenerID, implantUUID, sessionToken).Scan(&ok)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return ok, err
}

// VerifyC2HTTPIdentity checks an implant's session token against its bound value.
func (d *DB) VerifyC2HTTPIdentity(listenerID, implantUUID, sessionToken string) (bool, error) {
	if strings.TrimSpace(implantUUID) == "" || strings.TrimSpace(sessionToken) == "" {
		return false, nil
	}
	var ok bool
	err := d.QueryRow(`
SELECT (session_token = $3)
  FROM c2_http_identities
 WHERE listener_id = $1 AND implant_uuid = $2`,
		listenerID, implantUUID, sessionToken).Scan(&ok)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return ok, err
}

// UpdateC2SessionNote stores the operator's note for a session (its main
// business, owner, engagement context — free text).
func (d *DB) UpdateC2SessionNote(id, note string) error {
	_, err := d.Exec(`UPDATE c2_sessions SET note=$2 WHERE id=$1`, id, note)
	return err
}

// UpdateC2SessionInfo backfills collected host identity fields. Empty values
// keep the stored one (COALESCE-style per column).
func (d *DB) UpdateC2SessionInfo(id, username, hostname, osName, arch, externalIP string) error {
	_, err := d.Exec(`
UPDATE c2_sessions
   SET username = CASE WHEN $2 = '' THEN username ELSE $2 END,
       hostname = CASE WHEN $3 = '' THEN hostname ELSE $3 END,
       os       = CASE WHEN $4 = '' OR os <> 'unknown' THEN os ELSE $4 END,
       arch     = CASE WHEN $5 = '' OR arch <> 'unknown' THEN arch ELSE $5 END,
       external_ip = CASE WHEN $6 = '' THEN external_ip ELSE $6 END
 WHERE id = $1`, id, username, hostname, osName, arch, externalIP)
	return err
}

// DeleteC2Session removes one session; its tasks cascade.
func (d *DB) DeleteC2Session(id string) error {
	_, err := d.Exec(`DELETE FROM c2_sessions WHERE id=$1`, id)
	return err
}

// PruneC2DeadSessions removes every dead/killed session; returns rows removed.
func (d *DB) PruneC2DeadSessions() (int64, error) {
	res, err := d.Exec(`DELETE FROM c2_sessions WHERE status IN ('dead','killed')`)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}
